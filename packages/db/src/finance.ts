import { allocatePayment, monthlyCharge, monthPeriod, type AmountVersion, type ProrationMethod } from "@hv/settlement-engine";
import type { PoolClient } from "pg";
import { postJournalEntry, reverseJournalEntry } from "./ledger.js";

/**
 * Rent charges, payment assignment and the postings that follow from them,
 * as decided in docs/adr/0003-rent-charges-and-payments.md. Every function runs
 * inside the caller's tenant transaction (`withTenant`).
 */

export type RentKind = "base_rent" | "operating_cost_advance" | "heating_cost_advance";
export type UnitUsage = "apartment" | "garage" | "other";
const KINDS: readonly RentKind[] = ["base_rent", "operating_cost_advance", "heating_cost_advance"];

/** Account codes of the posting rules (SKR 04 rental chart). */
export const FINANCE_ACCOUNTS = {
  bank: "180000",
  tenantCredit: "350000",
  rentApartment: "410500",
  rentOther: "410600",
  rentGarage: "410690",
  advances: "410800",
} as const;

function incomeAccount(kind: RentKind, usage: UnitUsage): string {
  if (kind !== "base_rent") return FINANCE_ACCOUNTS.advances;
  return usage === "garage" ? FINANCE_ACCOUNTS.rentGarage : usage === "other" ? FINANCE_ACCOUNTS.rentOther : FINANCE_ACCOUNTS.rentApartment;
}

export type FinanceErrorCode =
  | "not_found"
  | "transaction_not_assignable"
  | "designation_exceeds_open_item"
  | "designation_exceeds_payment"
  | "account_not_postable"
  | "assignment_already_undone"
  | "refund_exceeds_credit"
  | "assignment_has_refunds";

/** A refusal the caller can show; `code` is not a sentence. */
export class FinanceError extends Error {
  constructor(readonly code: FinanceErrorCode) {
    super(code);
    this.name = "FinanceError";
  }
}

export interface ItemMove {
  /** YYYY-MM */
  readonly month: string;
  readonly kind: RentKind;
  readonly amountCents: bigint;
}

// --- Charges ---

/**
 * Brings the charges of `month` in line with the rent data: creates what is
 * missing and adds a correction row where the rent changed since. Covers every
 * tenancy that covers a day of the month or already has charges for it.
 * Money that becomes free through a correction, and open credit, is
 * reallocated afterwards. Returns the number of rows written.
 */
export async function generateCharges(c: PoolClient, tenantId: string, month: string, only?: { tenancyId: string }): Promise<{ created: number }> {
  const period = monthPeriod(month);
  const ids = (
    await c.query<{ id: string }>(
      `SELECT id FROM tenancy
       WHERE ($3::uuid IS NULL OR id = $3)
         AND (term && daterange($1::date, $2::date, '[]') OR EXISTS (SELECT FROM rent_charge r WHERE r.tenancy_id = tenancy.id AND r.month = $1::date))
       ORDER BY id`,
      [period.from, period.to, only?.tenancyId ?? null],
    )
  ).rows.map((r) => r.id);

  let created = 0;
  for (const tenancyId of ids) {
    const tenancy = await lockTenancy(c, tenancyId);
    const versions = (
      await c.query<{ kind: RentKind; amount: string; from: string; to: string | null }>(
        `SELECT kind, amount_cents::text AS amount, lower(valid)::text AS from, (upper(valid) - 1)::text AS to
         FROM rent_component WHERE tenancy_id = $1 AND valid && daterange($2::date, $3::date, '[]')`,
        [tenancyId, period.from, period.to],
      )
    ).rows;
    const existing = new Map(
      (
        await c.query<{ kind: RentKind; owed: string }>(
          "SELECT kind, sum(amount_cents)::text AS owed FROM rent_charge WHERE tenancy_id = $1 AND month = $2 GROUP BY kind",
          [tenancyId, period.from],
        )
      ).rows.map((r) => [r.kind, BigInt(r.owed)]),
    );

    let changed = false;
    for (const kind of KINDS) {
      const ofKind: AmountVersion[] = versions.filter((v) => v.kind === kind).map((v) => ({ from: v.from, to: v.to, amountCents: BigInt(v.amount) }));
      const target = monthlyCharge(month, tenancy, ofKind, tenancy.proration);
      const difference = target - (existing.get(kind) ?? 0n);
      if (difference === 0n) continue;
      await c.query("INSERT INTO rent_charge (tenant_id, tenancy_id, month, kind, amount_cents) VALUES ($1, $2, $3, $4, $5)", [
        tenantId,
        tenancyId,
        period.from,
        kind,
        difference.toString(),
      ]);
      created += 1;
      changed = true;
    }
    if (changed) await rebalance(c, tenantId, tenancyId);
  }
  return { created };
}

/** Re-runs `generateCharges` for every month that already has charges of the tenancy, e.g. after a rent change. */
export async function regenerateChargedMonths(c: PoolClient, tenantId: string, tenancyId: string): Promise<{ created: number }> {
  const months = (
    await c.query<{ month: string }>("SELECT DISTINCT to_char(month, 'YYYY-MM') AS month FROM rent_charge WHERE tenancy_id = $1 ORDER BY 1", [tenancyId])
  ).rows;
  let created = 0;
  for (const { month } of months) created += (await generateCharges(c, tenantId, month, { tenancyId })).created;
  return { created };
}

// --- Assigning bank transactions ---

export interface TenancyAssignmentResult {
  readonly assignmentId: string;
  readonly journalEntryId: string;
  /** What this payment settled at once, including credit applied by the rebalance that follows. */
  readonly allocations: readonly ItemMove[];
  /** What is left of this payment as the tenancy's credit. */
  readonly creditCents: bigint;
}

/**
 * Assigns a transaction to a tenancy (ADR 0003).
 *
 * Incoming, it is a payment. Without a designation it settles the oldest open
 * items first. With one, it settles exactly the designated amounts (§ 366 BGB:
 * the tenant decides); each must fit the open amount. Whatever remains becomes
 * the tenancy's credit on account 350000 and is applied to open items
 * automatically.
 *
 * Outgoing, it is a refund of credit to the tenant: it uses up the credit of
 * earlier payments, oldest first, and must not exceed it.
 */
export async function assignToTenancy(
  c: PoolClient,
  tenantId: string,
  transactionId: string,
  tenancyId: string,
  designation?: readonly ItemMove[],
): Promise<TenancyAssignmentResult> {
  const tenancy = await lockTenancy(c, tenancyId);
  const tx = await assignableTransaction(c, transactionId);
  if (tx.amount < 0n) {
    if (designation) throw new FinanceError("transaction_not_assignable");
    return refundCredit(c, tenantId, transactionId, tenancyId, tenancy, tx);
  }

  const open = await openItems(c, tenancyId);
  let moves: ItemMove[];
  if (designation) {
    const wanted = new Map<string, bigint>();
    for (const d of designation) wanted.set(itemKey(d), (wanted.get(itemKey(d)) ?? 0n) + d.amountCents);
    for (const [key, amount] of wanted) {
      if (amount <= 0n || amount > (open.get(key) ?? 0n)) throw new FinanceError("designation_exceeds_open_item");
    }
    if ([...wanted.values()].reduce((s, a) => s + a, 0n) > tx.amount) throw new FinanceError("designation_exceeds_payment");
    moves = [...wanted].map(([key, amountCents]) => ({ ...parseKey(key), amountCents }));
  } else {
    const items = [...open].map(([key, openCents]) => ({ key, month: parseKey(key).month, openCents }));
    moves = allocatePayment(tx.amount, items).allocations.map((a) => ({ ...parseKey(a.key), amountCents: a.amountCents }));
  }

  const accounts = await accountIds(c);
  const credit = new Map<string, bigint>();
  for (const m of moves) {
    const account = incomeAccount(m.kind, tenancy.usage);
    credit.set(account, (credit.get(account) ?? 0n) + m.amountCents);
  }
  const rest = tx.amount - moves.reduce((s, m) => s + m.amountCents, 0n);
  if (rest > 0n) credit.set(FINANCE_ACCOUNTS.tenantCredit, rest);

  const journalEntryId = await postJournalEntry(c, tenantId, {
    bookingDate: tx.bookingDate,
    description: tx.description,
    lines: [
      { accountId: accounts.get(FINANCE_ACCOUNTS.bank)!, amountCents: tx.amount, propertyId: tenancy.propertyId },
      ...[...credit].map(([code, amount]) => ({ accountId: accounts.get(code)!, amountCents: -amount, propertyId: tenancy.propertyId })),
    ],
  });
  const assignmentId = (
    await c.query<{ id: string }>(
      `INSERT INTO transaction_assignment (tenant_id, bank_transaction_id, tenancy_id, property_id, journal_entry_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, transactionId, tenancyId, tenancy.propertyId, journalEntryId],
    )
  ).rows[0]!.id;
  await insertAllocations(c, tenantId, assignmentId, tenancyId, journalEntryId, moves);
  await rebalance(c, tenantId, tenancyId);

  const net = await allocationsOf(c, assignmentId);
  return { assignmentId, journalEntryId, allocations: net, creditCents: tx.amount - net.reduce((s, m) => s + m.amountCents, 0n) };
}

/** Pays credit back: debit 350000, credit the bank, dated with the transfer. */
async function refundCredit(
  c: PoolClient,
  tenantId: string,
  transactionId: string,
  tenancyId: string,
  tenancy: LockedTenancy,
  tx: { amount: bigint; bookingDate: string; description: string },
): Promise<TenancyAssignmentResult> {
  const refund = -tx.amount;
  const credits = await paymentCredits(c, tenancyId);
  if (credits.reduce((s, p) => s + p.creditCents, 0n) < refund) throw new FinanceError("refund_exceeds_credit");

  const accounts = await accountIds(c);
  const journalEntryId = await postJournalEntry(c, tenantId, {
    bookingDate: tx.bookingDate,
    description: tx.description,
    lines: [
      { accountId: accounts.get(FINANCE_ACCOUNTS.tenantCredit)!, amountCents: refund, propertyId: tenancy.propertyId },
      { accountId: accounts.get(FINANCE_ACCOUNTS.bank)!, amountCents: tx.amount, propertyId: tenancy.propertyId },
    ],
  });
  const assignmentId = (
    await c.query<{ id: string }>(
      `INSERT INTO transaction_assignment (tenant_id, bank_transaction_id, tenancy_id, property_id, journal_entry_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, transactionId, tenancyId, tenancy.propertyId, journalEntryId],
    )
  ).rows[0]!.id;

  let rest = refund;
  for (const payment of credits) {
    if (rest === 0n) break;
    const used = payment.creditCents < rest ? payment.creditCents : rest;
    if (used <= 0n) continue;
    await c.query("INSERT INTO credit_refund (tenant_id, refund_assignment_id, payment_assignment_id, amount_cents) VALUES ($1, $2, $3, $4)", [
      tenantId,
      assignmentId,
      payment.id,
      used.toString(),
    ]);
    rest -= used;
  }
  const remaining = credits.reduce((s, p) => s + p.creditCents, 0n) - refund;
  return { assignmentId, journalEntryId, allocations: [], creditCents: remaining };
}

/**
 * Posts a transaction that is not a rent payment to an account of the chart,
 * e.g. an expense or other income, optionally with a property as cost centre.
 */
export async function postToAccount(
  c: PoolClient,
  tenantId: string,
  transactionId: string,
  accountCode: string,
  propertyId: string | null,
): Promise<{ assignmentId: string; journalEntryId: string }> {
  const tx = await assignableTransaction(c, transactionId);
  const account = (await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [accountCode])).rows[0];
  // The bank account itself and the tenants' credit are booked only by the functions above.
  if (!account || accountCode === FINANCE_ACCOUNTS.bank || accountCode === FINANCE_ACCOUNTS.tenantCredit) throw new FinanceError("account_not_postable");
  if (propertyId !== null && !(await c.query("SELECT 1 FROM property WHERE id = $1", [propertyId])).rows[0]) throw new FinanceError("not_found");

  const accounts = await accountIds(c);
  const journalEntryId = await postJournalEntry(c, tenantId, {
    bookingDate: tx.bookingDate,
    description: tx.description,
    lines: [
      { accountId: accounts.get(FINANCE_ACCOUNTS.bank)!, amountCents: tx.amount, ...(propertyId ? { propertyId } : {}) },
      { accountId: account.id, amountCents: -tx.amount, ...(propertyId ? { propertyId } : {}) },
    ],
  });
  const assignmentId = (
    await c.query<{ id: string }>(
      `INSERT INTO transaction_assignment (tenant_id, bank_transaction_id, account_id, property_id, journal_entry_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, transactionId, account.id, propertyId, journalEntryId],
    )
  ).rows[0]!.id;
  return { assignmentId, journalEntryId };
}

/**
 * Undoes an assignment: every journal entry it caused is reversed with the
 * entry's own booking date, the money it settled becomes open again (and is
 * covered by other credit where there is any), and the transaction can be
 * assigned anew.
 */
export async function undoAssignment(c: PoolClient, tenantId: string, assignmentId: string): Promise<{ reversalEntryIds: string[] }> {
  const head = (
    await c.query<{ tenancy_id: string | null }>("SELECT tenancy_id FROM transaction_assignment WHERE id = $1", [assignmentId])
  ).rows[0];
  if (!head) throw new FinanceError("not_found");
  // Same lock order as everywhere else: tenancy first, then the assignment.
  if (head.tenancy_id) await lockTenancy(c, head.tenancy_id);
  const assignment = (
    await c.query<{ tenancy_id: string | null; journal_entry_id: string; reversed: boolean }>(
      "SELECT tenancy_id, journal_entry_id, reversed_at IS NOT NULL AS reversed FROM transaction_assignment WHERE id = $1 FOR UPDATE",
      [assignmentId],
    )
  ).rows[0]!;
  if (assignment.reversed) throw new FinanceError("assignment_already_undone");
  // Credit of this payment that was paid back must be restored first, by undoing the refund.
  const refunded = (
    await c.query<{ n: string }>("SELECT coalesce(sum(amount_cents), 0)::text AS n FROM credit_refund WHERE payment_assignment_id = $1", [assignmentId])
  ).rows[0]!.n;
  if (BigInt(refunded) !== 0n) throw new FinanceError("assignment_has_refunds");

  const entries = (
    await c.query<{ id: string; booking_date: string; description: string }>(
      `SELECT e.id, e.booking_date::text, e.description FROM journal_entry e
       WHERE e.id = $1 OR e.id IN (SELECT journal_entry_id FROM payment_allocation WHERE assignment_id = $2)
       ORDER BY e.created_at, e.id`,
      [assignment.journal_entry_id, assignmentId],
    )
  ).rows;
  const reversalEntryIds: string[] = [];
  let mainReversal = "";
  for (const entry of entries) {
    const id = await reverseJournalEntry(c, tenantId, entry.id, { bookingDate: entry.booking_date, description: entry.description });
    reversalEntryIds.push(id);
    if (entry.id === assignment.journal_entry_id) mainReversal = id;
  }

  if (assignment.tenancy_id) {
    const net = await allocationsOf(c, assignmentId);
    await insertAllocations(c, tenantId, assignmentId, assignment.tenancy_id, mainReversal, net.map((m) => ({ ...m, amountCents: -m.amountCents })));
    // An undone refund gives the credit back to the payments it used.
    await c.query(
      `INSERT INTO credit_refund (tenant_id, refund_assignment_id, payment_assignment_id, amount_cents)
       SELECT $1, refund_assignment_id, payment_assignment_id, -sum(amount_cents) FROM credit_refund
       WHERE refund_assignment_id = $2 GROUP BY 2, 3 HAVING sum(amount_cents) <> 0`,
      [tenantId, assignmentId],
    );
  }
  await c.query("UPDATE transaction_assignment SET reversal_entry_id = $2, reversed_at = now() WHERE id = $1", [assignmentId, mainReversal]);
  if (assignment.tenancy_id) await rebalance(c, tenantId, assignment.tenancy_id);
  return { reversalEntryIds };
}

// --- Rebalancing ---

/**
 * Restores the tenancy's account after a change (ADR 0003):
 * 1. An item paid more than it is owed (after a correction) releases the
 *    excess, newest payment first, back to that payment's credit.
 * 2. Credit of active payments is applied to open items, oldest payment first,
 *    oldest month first.
 * Each payment's moves are posted in one entry against account 350000, dated
 * with the payment's booking date.
 */
export async function rebalance(c: PoolClient, tenantId: string, tenancyId: string): Promise<void> {
  const tenancy = await lockTenancy(c, tenancyId);
  const payments = (
    await c.query<{ id: string; journal_entry_id: string; amount: string; booking_date: string; description: string }>(
      `SELECT a.id, a.journal_entry_id, t.amount_cents::text AS amount, t.booking_date::text,
              coalesce(nullif(trim(t.remittance_info), ''), nullif(trim(t.counterparty_name), ''), t.id::text) AS description
       FROM transaction_assignment a JOIN bank_transaction t ON t.id = a.bank_transaction_id
       WHERE a.tenancy_id = $1 AND a.reversed_at IS NULL AND t.amount_cents > 0
       ORDER BY t.booking_date, a.created_at, a.id`,
      [tenancyId],
    )
  ).rows;
  if (payments.length === 0) return;
  const refunded = new Map((await paymentCredits(c, tenancyId)).map((p) => [p.id, p.refundedCents]));

  const owed = new Map<string, bigint>();
  for (const r of (
    await c.query<{ month: string; kind: RentKind; owed: string }>(
      "SELECT to_char(month, 'YYYY-MM') AS month, kind, sum(amount_cents)::text AS owed FROM rent_charge WHERE tenancy_id = $1 GROUP BY 1, 2",
      [tenancyId],
    )
  ).rows) {
    owed.set(itemKey(r), BigInt(r.owed));
  }
  // Net allocation per payment and item.
  const byPayment = new Map<string, Map<string, bigint>>(payments.map((p) => [p.id, new Map()]));
  for (const r of (
    await c.query<{ assignment_id: string; month: string; kind: RentKind; amount: string }>(
      `SELECT assignment_id, to_char(month, 'YYYY-MM') AS month, kind, sum(amount_cents)::text AS amount
       FROM payment_allocation WHERE tenancy_id = $1 GROUP BY 1, 2, 3`,
      [tenancyId],
    )
  ).rows) {
    const map = byPayment.get(r.assignment_id);
    if (map && BigInt(r.amount) !== 0n) map.set(itemKey(r), BigInt(r.amount));
  }
  const paid = (key: string) => [...byPayment.values()].reduce((s, m) => s + (m.get(key) ?? 0n), 0n);
  const moves = new Map<string, ItemMove[]>(payments.map((p) => [p.id, []]));
  const move = (paymentId: string, key: string, amountCents: bigint) => {
    const map = byPayment.get(paymentId)!;
    map.set(key, (map.get(key) ?? 0n) + amountCents);
    moves.get(paymentId)!.push({ ...parseKey(key), amountCents });
  };

  // 1. Release overpaid items, newest payment first.
  const keys = new Set([...owed.keys(), ...[...byPayment.values()].flatMap((m) => [...m.keys()])]);
  for (const key of keys) {
    let excess = paid(key) - (owed.get(key) ?? 0n);
    for (const p of [...payments].reverse()) {
      if (excess <= 0n) break;
      const share = byPayment.get(p.id)!.get(key) ?? 0n;
      const release = share < excess ? share : excess;
      if (release > 0n) {
        move(p.id, key, -release);
        excess -= release;
      }
    }
  }

  // 2. Apply credit, oldest payment first.
  for (const p of payments) {
    const allocated = [...byPayment.get(p.id)!.values()].reduce((s, a) => s + a, 0n);
    const credit = BigInt(p.amount) - allocated - (refunded.get(p.id) ?? 0n);
    if (credit <= 0n) continue;
    const items = [...keys]
      .map((key) => ({ key, month: parseKey(key).month, openCents: (owed.get(key) ?? 0n) - paid(key) }))
      .filter((i) => i.openCents > 0n);
    if (items.length === 0) break;
    for (const a of allocatePayment(credit, items).allocations) move(p.id, a.key, a.amountCents);
  }

  // Post each payment's moves.
  const accounts = await accountIds(c);
  for (const p of payments) {
    const own = moves.get(p.id)!;
    if (own.length === 0) continue;
    const perAccount = new Map<string, bigint>();
    for (const m of own) {
      const account = incomeAccount(m.kind, tenancy.usage);
      perAccount.set(account, (perAccount.get(account) ?? 0n) + m.amountCents);
    }
    const total = own.reduce((s, m) => s + m.amountCents, 0n);
    const lines = [
      { accountId: accounts.get(FINANCE_ACCOUNTS.tenantCredit)!, amountCents: total, propertyId: tenancy.propertyId },
      ...[...perAccount].map(([code, amount]) => ({ accountId: accounts.get(code)!, amountCents: -amount, propertyId: tenancy.propertyId })),
    ].filter((l) => l.amountCents !== 0n);
    // Moves that cancel out on the accounts (e.g. base rent of one month to base rent of another)
    // change nothing in the ledger; they point to the payment's own entry.
    const entry = lines.length === 0 ? p.journal_entry_id : await postJournalEntry(c, tenantId, { bookingDate: p.booking_date, description: p.description, lines });
    await insertAllocations(c, tenantId, p.id, tenancyId, entry, own);
  }
}

// --- Helpers ---

/** Active payments of the tenancy, oldest first, with what is left of each as credit. */
async function paymentCredits(c: PoolClient, tenancyId: string): Promise<{ id: string; creditCents: bigint; refundedCents: bigint }[]> {
  const rows = (
    await c.query<{ id: string; amount: string; allocated: string; refunded: string }>(
      `SELECT a.id, t.amount_cents::text AS amount,
              (SELECT coalesce(sum(amount_cents), 0) FROM payment_allocation WHERE assignment_id = a.id)::text AS allocated,
              (SELECT coalesce(sum(amount_cents), 0) FROM credit_refund WHERE payment_assignment_id = a.id)::text AS refunded
       FROM transaction_assignment a JOIN bank_transaction t ON t.id = a.bank_transaction_id
       WHERE a.tenancy_id = $1 AND a.reversed_at IS NULL AND t.amount_cents > 0
       ORDER BY t.booking_date, a.created_at, a.id`,
      [tenancyId],
    )
  ).rows;
  return rows.map((r) => ({
    id: r.id,
    creditCents: BigInt(r.amount) - BigInt(r.allocated) - BigInt(r.refunded),
    refundedCents: BigInt(r.refunded),
  }));
}

interface LockedTenancy {
  readonly from: string;
  readonly to: string | null;
  readonly proration: ProrationMethod;
  readonly usage: UnitUsage;
  readonly propertyId: string;
}

/** Locks the tenancy; every change to its account runs under this lock. */
async function lockTenancy(c: PoolClient, tenancyId: string): Promise<LockedTenancy> {
  const row = (
    await c.query<{ from: string; to: string | null; proration: ProrationMethod; usage: UnitUsage; property_id: string }>(
      `SELECT lower(t.term)::text AS from, (upper(t.term) - 1)::text AS to, t.proration, u.usage, b.property_id
       FROM tenancy t JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
       WHERE t.id = $1 FOR UPDATE OF t`,
      [tenancyId],
    )
  ).rows[0];
  if (!row) throw new FinanceError("not_found");
  return { from: row.from, to: row.to, proration: row.proration, usage: row.usage, propertyId: row.property_id };
}

async function assignableTransaction(c: PoolClient, transactionId: string): Promise<{ amount: bigint; bookingDate: string; description: string }> {
  const tx = (
    await c.query<{ amount: string; booking_date: string; description: string; assigned: boolean }>(
      `SELECT t.amount_cents::text AS amount, t.booking_date::text,
              coalesce(nullif(trim(t.remittance_info), ''), nullif(trim(t.counterparty_name), ''), t.id::text) AS description,
              EXISTS (SELECT FROM transaction_assignment a WHERE a.bank_transaction_id = t.id AND a.reversed_at IS NULL) AS assigned
       FROM bank_transaction t WHERE t.id = $1`,
      [transactionId],
    )
  ).rows[0];
  if (!tx) throw new FinanceError("not_found");
  // A concurrent second assignment is stopped by the unique index on active assignments.
  if (tx.assigned) throw new FinanceError("transaction_not_assignable");
  return { amount: BigInt(tx.amount), bookingDate: tx.booking_date, description: tx.description };
}

/** Open amount per item (`month|kind`), only items with something open. */
async function openItems(c: PoolClient, tenancyId: string): Promise<Map<string, bigint>> {
  const rows = (
    await c.query<{ month: string; kind: RentKind; open: string }>(
      `SELECT to_char(o.month, 'YYYY-MM') AS month, o.kind, (o.owed - coalesce(p.paid, 0))::text AS open
       FROM (SELECT month, kind, sum(amount_cents) AS owed FROM rent_charge WHERE tenancy_id = $1 GROUP BY 1, 2) o
       LEFT JOIN (SELECT month, kind, sum(amount_cents) AS paid FROM payment_allocation WHERE tenancy_id = $1 GROUP BY 1, 2) p
         USING (month, kind)
       WHERE o.owed > coalesce(p.paid, 0)`,
      [tenancyId],
    )
  ).rows;
  return new Map(rows.map((r) => [itemKey(r), BigInt(r.open)]));
}

async function allocationsOf(c: PoolClient, assignmentId: string): Promise<ItemMove[]> {
  const rows = (
    await c.query<{ month: string; kind: RentKind; amount: string }>(
      `SELECT to_char(month, 'YYYY-MM') AS month, kind, sum(amount_cents)::text AS amount
       FROM payment_allocation WHERE assignment_id = $1 GROUP BY 1, 2
       HAVING sum(amount_cents) <> 0
       ORDER BY 1, array_position(ARRAY['base_rent', 'operating_cost_advance', 'heating_cost_advance'], kind)`,
      [assignmentId],
    )
  ).rows;
  return rows.map((r) => ({ month: r.month, kind: r.kind, amountCents: BigInt(r.amount) }));
}

async function insertAllocations(
  c: PoolClient,
  tenantId: string,
  assignmentId: string,
  tenancyId: string,
  journalEntryId: string,
  moves: readonly ItemMove[],
): Promise<void> {
  const nonZero = moves.filter((m) => m.amountCents !== 0n);
  if (nonZero.length === 0) return;
  await c.query(
    `INSERT INTO payment_allocation (tenant_id, assignment_id, tenancy_id, month, kind, amount_cents, journal_entry_id)
     SELECT $1, $2, $3, (m.month || '-01')::date, m.kind, m.amount, $4
     FROM unnest($5::text[], $6::text[], $7::bigint[]) AS m (month, kind, amount)`,
    [
      tenantId,
      assignmentId,
      tenancyId,
      journalEntryId,
      nonZero.map((m) => m.month),
      nonZero.map((m) => m.kind),
      nonZero.map((m) => m.amountCents.toString()),
    ],
  );
}

async function accountIds(c: PoolClient): Promise<Map<string, string>> {
  const codes = Object.values(FINANCE_ACCOUNTS);
  const rows = (await c.query<{ id: string; code: string }>("SELECT id, code FROM account WHERE code = ANY($1::text[])", [codes])).rows;
  // Every organization gets the chart at registration; a missing account is a broken setup.
  if (rows.length !== codes.length) throw new Error(`Chart of accounts lacks one of ${codes.join(", ")}`);
  return new Map(rows.map((r) => [r.code, r.id]));
}

const itemKey = (item: { month: string; kind: RentKind }) => `${item.month}|${item.kind}`;
const parseKey = (key: string): { month: string; kind: RentKind } => {
  const [month, kind] = key.split("|") as [string, RentKind];
  return { month, kind };
};
