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
  const tenancies = (
    await client.query<{ id: string; from: string; to: string | null; proration: ProrationMethod; state: FederalState | null }>(
      `SELECT t.id, lower(t.term)::text AS from, (upper(t.term) - 1)::text AS to, t.proration, b.state
       FROM tenancy t JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE t.term && daterange($1::date, $2::date, '[]') ORDER BY lower(t.term), t.id`,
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

  const created: string[] = [];
  for (const tenancy of tenancies) {
    const own = versions
      .filter((v) => v.tenancyId === tenancy.id)
      .map((v) => ({ kind: v.kind, amountCents: BigInt(v.amountCents), from: v.from, to: v.to }));
    for (const charge of monthlyCharges(month, tenancy, own, tenancy.proration)) {
      const row = (
        await client.query<{ id: string }>(
          `INSERT INTO rent_charge (tenant_id, tenancy_id, period_month, kind, amount_cents, due_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenancy_id, period_month, kind) DO NOTHING RETURNING id`,
          [tenantId, tenancy.id, period.from, charge.kind, charge.amountCents.toString(), rentDueDate(charge.dueDate, tenancy.state)],
        )
      ).rows[0];
      if (row) created.push(row.id);
    }
  }
  const withNew = (
    await client.query<{ tenancy_id: string }>("SELECT DISTINCT tenancy_id FROM rent_charge WHERE id = ANY($1::uuid[]) ORDER BY tenancy_id", [created])
  ).rows;
  for (const { tenancy_id } of withNew) await applyTenancyCredit(client, tenantId, tenancy_id, bookingDate);
  return created;
}

/**
 * Recalculates the due date of every rent charge of the caller's tenant from
 * its period start and the federal state of its building (§ 556b (1) BGB),
 * e.g. after a building's state was entered or charges were created by an
 * older version. Charges from a settlement keep the date they were given.
 * Returns how many changed.
 */
export async function refreshDueDates(client: PoolClient): Promise<number> {
  const rows = (
    await client.query<{ id: string; start: string; state: FederalState | null; due: string }>(
      `SELECT c.id, greatest(c.period_month, lower(t.term))::text AS start, b.state, c.due_date::text AS due
       FROM rent_charge c JOIN tenancy t ON t.id = c.tenancy_id JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE c.kind <> 'settlement_balance' AND c.cancelled_at IS NULL`,
    )
  ).rows;
  let changed = 0;
  for (const row of rows) {
    const due = rentDueDate(row.start, row.state);
    if (due === row.due) continue;
    await client.query("UPDATE rent_charge SET due_date = $2 WHERE id = $1", [row.id, due]);
    changed += 1;
  }
  return changed;
}
