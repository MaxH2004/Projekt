import { monthlyCharges, monthPeriod, rentDueDate, type FederalState, type ProrationMethod } from "@hv/settlement-engine";
import type { PoolClient } from "pg";
import { applyTenancyCredit, todayInGermany } from "./tenant-account.js";

/**
 * Creates the rent charges of all tenancies of the caller's tenant for one
 * month (YYYY-MM) from their rent components, inside the caller's tenant
 * transaction. Charges that exist already are left as they are, so running a
 * month again only adds what is missing. Credit of a tenancy that got new
 * charges is applied to them right away, booked on `bookingDate`. Returns the
 * ids of new charges.
 *
 * Used by the API on request and by the worker every month.
 */
export async function generateRentCharges(client: PoolClient, tenantId: string, month: string, bookingDate: string = todayInGermany()): Promise<string[]> {
  const period = monthPeriod(month);
  // Lock matched tenancies FOR UPDATE in canonical ID order up front so INSERT FK checks
  // never upgrade FOR KEY SHARE -> FOR UPDATE inside applyTenancyCredit.
  const tenancies = (
    await client.query<{ id: string; from: string; to: string | null; proration: ProrationMethod; state: FederalState | null }>(
      `SELECT t.id, lower(t.term)::text AS from, (upper(t.term) - 1)::text AS to, t.proration, b.state
       FROM tenancy t JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE t.term && daterange($1::date, $2::date, '[]') ORDER BY t.id FOR UPDATE OF t`,
      [period.from, period.to],
    )
  ).rows;
  if (tenancies.length === 0) return [];
  const versions = (
    await client.query<{ tenancyId: string; kind: string; amountCents: string; from: string; to: string | null }>(
      `SELECT tenancy_id AS "tenancyId", kind, amount_cents::text AS "amountCents",
              lower(valid)::text AS from, (upper(valid) - 1)::text AS to
       FROM rent_component WHERE tenancy_id = ANY($1::uuid[]) AND valid && daterange($2::date, $3::date, '[]')`,
      [tenancies.map((t) => t.id), period.from, period.to],
    )
  ).rows;

  const versionsByTenancy = new Map<string, { kind: string; amountCents: bigint; from: string; to: string | null }[]>();
  for (const v of versions) {
    const list = versionsByTenancy.get(v.tenancyId) ?? [];
    list.push({ kind: v.kind, amountCents: BigInt(v.amountCents), from: v.from, to: v.to });
    versionsByTenancy.set(v.tenancyId, list);
  }

  const rowsToInsert: { tenancyId: string; kind: string; amount: string; due: string }[] = [];
  for (const tenancy of tenancies) {
    const own = versionsByTenancy.get(tenancy.id) ?? [];
    for (const charge of monthlyCharges(month, tenancy, own, tenancy.proration)) {
      rowsToInsert.push({
        tenancyId: tenancy.id,
        kind: charge.kind,
        amount: charge.amountCents.toString(),
        due: rentDueDate(charge.dueDate, tenancy.state),
      });
    }
  }
  if (rowsToInsert.length === 0) return [];

  const inserted = (
    await client.query<{ id: string; tenancyId: string }>(
      `INSERT INTO rent_charge (tenant_id, tenancy_id, period_month, kind, amount_cents, due_date)
       SELECT $1, t.tenancy_id, $2::date, t.kind, t.amount_cents, t.due_date
       FROM unnest($3::uuid[], $4::text[], $5::bigint[], $6::date[]) AS t(tenancy_id, kind, amount_cents, due_date)
       ON CONFLICT (tenancy_id, period_month, kind) WHERE kind <> 'settlement_balance' DO NOTHING
       RETURNING id, tenancy_id AS "tenancyId"`,
      [
        tenantId,
        period.from,
        rowsToInsert.map((r) => r.tenancyId),
        rowsToInsert.map((r) => r.kind),
        rowsToInsert.map((r) => r.amount),
        rowsToInsert.map((r) => r.due),
      ],
    )
  ).rows;

  const created = inserted.map((r) => r.id);
  const withNew = [...new Set(inserted.map((r) => r.tenancyId))].sort();
  for (const tenancyId of withNew) await applyTenancyCredit(client, tenantId, tenancyId, bookingDate);
  return created;
}

/**
 * Recalculates the due date of every rent charge of the caller's tenant from
 * its period start and the federal state of its building (§ 556b (1) BGB),
 * e.g. after a building's state was entered or charges were created by an
 * older version. Charges from a settlement keep the date they were given.
 * Returns how many changed.
 */
export async function refreshDueDates(client: PoolClient, buildingId?: string): Promise<number> {
  // Lock tenancies in canonical ID order, then their active charges, matching global lock order.
  await client.query(
    `SELECT t.id FROM tenancy t JOIN unit u ON u.id = t.unit_id
     WHERE ($1::uuid IS NULL OR u.building_id = $1)
       AND EXISTS (SELECT FROM rent_charge c WHERE c.tenancy_id = t.id AND c.kind <> 'settlement_balance' AND c.cancelled_at IS NULL)
     ORDER BY t.id FOR SHARE OF t`,
    [buildingId ?? null],
  );
  const rows = (
    await client.query<{ id: string; start: string; state: FederalState | null; due: string }>(
      `SELECT c.id, greatest(c.period_month, lower(t.term))::text AS start, b.state, c.due_date::text AS due
       FROM rent_charge c JOIN tenancy t ON t.id = c.tenancy_id JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE c.kind <> 'settlement_balance' AND c.cancelled_at IS NULL AND ($1::uuid IS NULL OR u.building_id = $1)
       ORDER BY c.tenancy_id, c.id FOR UPDATE OF c`,
      [buildingId ?? null],
    )
  ).rows;
  const ids: string[] = [];
  const dues: string[] = [];
  for (const row of rows) {
    const due = rentDueDate(row.start, row.state);
    if (due === row.due) continue;
    ids.push(row.id);
    dues.push(due);
  }
  if (ids.length === 0) return 0;
  await client.query(
    `UPDATE rent_charge c SET due_date = u.due_date
     FROM unnest($1::uuid[], $2::date[]) AS u(id, due_date)
     WHERE c.id = u.id`,
    [ids, dues],
  );
  return ids.length;
}
