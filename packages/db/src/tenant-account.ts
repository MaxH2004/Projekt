import { monthlyCharges, monthPeriod, rentDueDate, type FederalState, type ProrationMethod } from "@hv/settlement-engine";
import type { PoolClient } from "pg";
import { postJournalEntry } from "./ledger.js";
import { ENTRY_DESCRIPTION, incomeAccount, INCOME_ACCOUNTS, POSTING_ACCOUNTS, type ChargeKind, type UnitUsage } from "./posting-rules.js";

/**
 * The tenant's account beyond single payments: applying credit to open
 * charges and correcting charges after the rent data changed. Every function
 * runs inside the caller's tenant transaction; see
 * docs/domain-rules/rent-and-payments.md.
 */

const KIND_ORDER = ["base_rent", "operating_cost_advance", "heating_cost_advance", "settlement_balance"];

/** Today in Germany, as YYYY-MM-DD: the booking date of automatic entries. */
export function todayInGermany(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(now);
}

interface Tenancy {
  readonly id: string;
  readonly from: string;
  readonly to: string | null;
  readonly proration: ProrationMethod;
  readonly usage: UnitUsage;
  readonly propertyId: string;
  readonly state: FederalState | null;
}

/** Locks the tenancy: every change to its credit runs one at a time. */
async function lockTenancy(c: PoolClient, tenancyId: string): Promise<Tenancy> {
  const row = (
    await c.query<Tenancy>(
      `SELECT t.id, lower(t.term)::text AS from, (upper(t.term) - 1)::text AS to, t.proration, u.usage, b.property_id AS "propertyId", b.state
       FROM tenancy t JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE t.id = $1 FOR UPDATE OF t`,
      [tenancyId],
    )
  ).rows[0];
  if (!row) throw new Error(`Tenancy ${tenancyId} not found`);
  return row;
}

async function accountIds(c: PoolClient): Promise<Map<string, string>> {
  const codes = [POSTING_ACCOUNTS.tenantCredit, ...INCOME_ACCOUNTS];
  const rows = (await c.query<{ code: string; id: string }>("SELECT code, id FROM account WHERE code = ANY($1::text[])", [codes])).rows;
  const map = new Map(rows.map((r) => [r.code, r.id]));
  const missing = codes.filter((code) => !map.has(code));
  if (missing.length) throw new Error(`Chart of accounts lacks ${missing.join(", ")}`);
  return map;
}

/** Credit of the tenancy: what payments in force did not cover, less overpayments paid back. */
async function creditOf(c: PoolClient, tenancyId: string): Promise<number> {
  const row = (
    await c.query<{ credit: string }>(
      `SELECT (
         (SELECT coalesce(sum(p.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = p.id), 0)), 0)
          FROM payment p WHERE p.tenancy_id = $1 AND p.reversal_entry_id IS NULL)
         - (SELECT coalesce(sum(r.amount_cents), 0) FROM credit_refund r
            WHERE r.tenancy_id = $1 AND r.reason = 'overpayment' AND r.reversal_entry_id IS NULL))::text AS credit`,
      [tenancyId],
    )
  ).rows[0]!;
  return Number(row.credit);
}

/**
 * Moves amounts between tenant credit and income for one payment in one
 * journal entry and records them as allocations: positive amounts apply
 * credit to a charge, negative ones release it again.
 */
async function postMoves(
  c: PoolClient,
  tenantId: string,
  tenancy: Tenancy,
  paymentId: string,
  bookingDate: string,
  description: string,
  moves: readonly { chargeId: string; kind: ChargeKind; amountCents: number }[],
  accounts: Map<string, string>,
): Promise<void> {
  const total = moves.reduce((sum, m) => sum + m.amountCents, 0);
  const income = new Map<string, number>();
  for (const m of moves) {
    const code = incomeAccount(m.kind, tenancy.usage);
    income.set(code, (income.get(code) ?? 0) + m.amountCents);
  }
  const entryId = await postJournalEntry(c, tenantId, {
    bookingDate,
    description,
    lines: [
      { accountId: accounts.get(POSTING_ACCOUNTS.tenantCredit)!, amountCents: BigInt(total), propertyId: tenancy.propertyId },
      ...[...income].filter(([, cents]) => cents !== 0).map(([code, cents]) => ({ accountId: accounts.get(code)!, amountCents: -BigInt(cents), propertyId: tenancy.propertyId })),
    ],
  });
  for (const m of moves) {
    await c.query(
      `INSERT INTO payment_allocation (tenant_id, tenancy_id, payment_id, charge_id, amount_cents, journal_entry_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, tenancy.id, paymentId, m.chargeId, m.amountCents, entryId],
    );
  }
}

/**
 * Covers open charges of the tenancy, oldest first, with its credit. For each
 * payment whose credit is used, one entry moves the amount from tenant
 * credit to income. Returns the amount applied.
 */
export async function applyTenancyCredit(c: PoolClient, tenantId: string, tenancyId: string, bookingDate: string): Promise<number> {
  const tenancy = await lockTenancy(c, tenancyId);
  let available = await creditOf(c, tenancyId);
  if (available <= 0) return 0;

  const charges = (
    await c.query<{ id: string; kind: ChargeKind; open: string }>(
      `SELECT c.id, c.kind, (c.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
                WHERE a.charge_id = c.id AND p.reversal_entry_id IS NULL), 0))::text AS open
       FROM rent_charge c WHERE c.tenancy_id = $1 AND c.cancelled_at IS NULL
       ORDER BY c.due_date, c.period_month, array_position($2::text[], c.kind), c.id FOR UPDATE OF c`,
      [tenancyId, KIND_ORDER],
    )
  ).rows.map((ch) => ({ ...ch, open: Number(ch.open) })).filter((ch) => ch.open > 0);
  const refundedRow = (
    await c.query<{ total: string }>(
      `SELECT coalesce(sum(r.amount_cents), 0)::text AS total FROM credit_refund r
       WHERE r.tenancy_id = $1 AND r.reason = 'overpayment' AND r.reversal_entry_id IS NULL`,
      [tenancyId],
    )
  ).rows[0]!;
  let refundedLeft = Number(refundedRow.total);

  const payments = (
    await c.query<{ id: string; unallocated: string; receivedOn: string }>(
      `SELECT p.id, (p.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = p.id), 0))::text AS unallocated,
              p.received_on::text AS "receivedOn"
       FROM payment p WHERE p.tenancy_id = $1 AND p.reversal_entry_id IS NULL ORDER BY p.received_on, p.created_at, p.id FOR UPDATE`,
      [tenancyId],
    )
  ).rows
    .map((p) => {
      let left = Number(p.unallocated);
      // Consume prior overpayment refunds FIFO so newly arriving credit is never attributed to an older refunded payment.
      if (left > 0 && refundedLeft > 0) {
        const consumed = Math.min(left, refundedLeft);
        left -= consumed;
        refundedLeft -= consumed;
      }
      return { id: p.id, left, receivedOn: p.receivedOn };
    })
    .filter((p) => p.left > 0 && p.receivedOn <= bookingDate);

  // Pair charges with payment credit, oldest of each first, up to the available credit.
  const byPayment = new Map<string, { chargeId: string; kind: ChargeKind; amountCents: number }[]>();
  for (const charge of charges) {
    for (const payment of payments) {
      if (charge.open === 0 || available === 0) break;
      const take = Math.min(charge.open, payment.left, available);
      if (take === 0) continue;
      byPayment.set(payment.id, [...(byPayment.get(payment.id) ?? []), { chargeId: charge.id, kind: charge.kind, amountCents: take }]);
      charge.open -= take;
      payment.left -= take;
      available -= take;
    }
  }
  if (byPayment.size === 0) return 0;

  const accounts = await accountIds(c);
  let applied = 0;
  for (const [paymentId, moves] of byPayment) {
    await postMoves(c, tenantId, tenancy, paymentId, bookingDate, ENTRY_DESCRIPTION.creditApplied, moves, accounts);
    applied += moves.reduce((sum, m) => sum + m.amountCents, 0);
  }
  await c.query("SET CONSTRAINTS payment_allocation_within_amounts IMMEDIATE");
  await c.query("SET CONSTRAINTS payment_allocation_within_amounts DEFERRED");
  return applied;
}

/**
 * Brings the charges of the tenancy in line with its rent data, for every
 * month that has charges, after a rent change, a new end date or another
 * proration:
 * - an amount that changed is corrected;
 * - a lowered charge that payments covered beyond the new amount releases the
 *   excess back to the tenant's credit, newest payment first, booked from
 *   income to 350000 on `bookingDate`;
 * - a charge no longer owed is cancelled (and brought back if it is owed
 *   again later); a charge the user cancelled stays cancelled;
 * - a component that is owed now but had no charge in such a month is added.
 * Afterwards the credit is applied to what is open. Returns the number of
 * charges changed.
 */
export async function correctCharges(c: PoolClient, tenantId: string, tenancyId: string, bookingDate: string): Promise<number> {
  const tenancy = await lockTenancy(c, tenancyId);
  const charges = (
    await c.query<{ id: string; month: string; kind: ChargeKind; amount: string; cancelled: boolean; byCorrection: boolean; covered: string }>(
      `SELECT c.id, to_char(c.period_month, 'YYYY-MM') AS month, c.kind, c.amount_cents::text AS amount,
              c.cancelled_at IS NOT NULL AS cancelled, c.cancelled_by_correction AS "byCorrection",
              coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
                        WHERE a.charge_id = c.id AND p.reversal_entry_id IS NULL), 0)::text AS covered
       FROM rent_charge c WHERE c.tenancy_id = $1 AND c.kind <> 'settlement_balance' ORDER BY c.id FOR UPDATE OF c`,
      [tenancyId],
    )
  ).rows.map((ch) => ({ ...ch, amount: Number(ch.amount) }));
  if (charges.length === 0) return 0;
  const versions = (
    await c.query<{ kind: string; amountCents: string; from: string; to: string | null }>(
      `SELECT kind, amount_cents::text AS "amountCents", lower(valid)::text AS from, (upper(valid) - 1)::text AS to
       FROM rent_component WHERE tenancy_id = $1`,
      [tenancyId],
    )
  ).rows.map((v) => ({ kind: v.kind, amountCents: BigInt(v.amountCents), from: v.from, to: v.to }));

  // Loaded on first use: most corrections post nothing.
  let accounts: Map<string, string> | undefined;
  let changed = 0;
  for (const month of [...new Set(charges.map((ch) => ch.month))].sort()) {
    const targets = new Map(monthlyCharges(month, tenancy, versions, tenancy.proration).map((t) => [t.kind, t]));
    const kinds = new Set([...targets.keys(), ...charges.filter((ch) => ch.month === month).map((ch) => ch.kind)]);
    for (const kind of kinds) {
      const target = targets.get(kind);
      const targetCents = target ? Number(target.amountCents) : 0;
      const charge = charges.find((ch) => ch.month === month && ch.kind === kind);

      if (!charge) {
        if (targetCents > 0) {
          await c.query(
            `INSERT INTO rent_charge (tenant_id, tenancy_id, period_month, kind, amount_cents, due_date) VALUES ($1, $2, $3, $4, $5, $6)`,
            [tenantId, tenancyId, monthPeriod(month).from, kind, targetCents, rentDueDate(target!.dueDate, tenancy.state)],
          );
          changed += 1;
        }
        continue;
      }
      if (charge.cancelled) {
        if (charge.byCorrection && targetCents > 0) {
          await c.query("UPDATE rent_charge SET cancelled_at = NULL, cancelled_by_correction = false, amount_cents = $2 WHERE id = $1", [charge.id, targetCents]);
          changed += 1;
        }
        continue;
      }
      if (charge.amount === targetCents) continue;

      const excess = Number(charge.covered) - targetCents;
      if (excess > 0) {
        accounts ??= await accountIds(c);
        await releaseFromCharge(c, tenantId, tenancy, charge.id, charge.kind, excess, bookingDate, accounts);
      }
      if (targetCents > 0) {
        await c.query("UPDATE rent_charge SET amount_cents = $2 WHERE id = $1", [charge.id, targetCents]);
      } else {
        await c.query("UPDATE rent_charge SET cancelled_at = now(), cancelled_by_correction = true WHERE id = $1", [charge.id]);
      }
      changed += 1;
    }
  }
  if (changed > 0) {
    await c.query("SET CONSTRAINTS rent_charge_within_covered IMMEDIATE");
    await c.query("SET CONSTRAINTS rent_charge_within_covered DEFERRED");
    await applyTenancyCredit(c, tenantId, tenancyId, bookingDate);
  }
  return changed;
}

/** Releases `amountCents` of what payments put on a charge, newest payment first. */
async function releaseFromCharge(
  c: PoolClient,
  tenantId: string,
  tenancy: Tenancy,
  chargeId: string,
  kind: ChargeKind,
  amountCents: number,
  bookingDate: string,
  accounts: Map<string, string>,
): Promise<void> {
  const shares = (
    await c.query<{ paymentId: string; receivedOn: string; net: string }>(
      `SELECT a.payment_id AS "paymentId", p.received_on::text AS "receivedOn", sum(a.amount_cents)::text AS net
       FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
       WHERE a.charge_id = $1 AND p.reversal_entry_id IS NULL
       GROUP BY a.payment_id, p.received_on, p.created_at HAVING sum(a.amount_cents) > 0
       ORDER BY p.received_on DESC, p.created_at DESC`,
      [chargeId],
    )
  ).rows;
  let left = amountCents;
  for (const share of shares) {
    if (left === 0) break;
    const take = Math.min(left, Number(share.net));
    const revDate = bookingDate >= share.receivedOn ? bookingDate : share.receivedOn;
    await postMoves(c, tenantId, tenancy, share.paymentId, revDate, ENTRY_DESCRIPTION.creditReleased, [{ chargeId, kind, amountCents: -take }], accounts);
    left -= take;
  }
}
