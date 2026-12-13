import { Injectable } from "@nestjs/common";
import {
  CHARGE_KINDS,
  type ChargeKind,
  type DunningLevel,
  type Payment,
  type PaymentReminderInput,
  type PaymentReminderItem,
  type PaymentReminderRecord,
  type RentCharge,
  type RentComponentKind,
  type TenancyBalance,
  type UnitUsage,
} from "@hv/contracts";
import { generateRentCharges, postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@hv/db";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";
import { CREDIT, lockTenancy } from "./credit.service.js";
import { ENTRY_DESCRIPTION, INCOME_ACCOUNTS, incomeAccount, POSTING_ACCOUNTS } from "./posting-rules.js";

export interface PaymentInput {
  tenancyId: string;
  receivedOn: string;
  amountCents: number;
  reference?: string | null;
  allocations?: { chargeId: string; amountCents: number }[];
  /** Set when the payment books an imported bank transaction. */
  bankTransactionId?: string;
}

export interface ChargeFilter {
  tenancyId?: string;
  month?: string;
  openOnly?: boolean;
}

/** Amount of a charge that payments still in force have not covered. */
const OPEN = `CASE WHEN c.cancelled_at IS NOT NULL THEN 0 ELSE c.amount_cents - coalesce((
    SELECT sum(a.amount_cents) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
    WHERE a.charge_id = c.id AND p.reversal_entry_id IS NULL), 0) END`;

const CHARGE = `c.id, c.tenancy_id AS "tenancyId", to_char(c.period_month, 'YYYY-MM') AS month, c.kind,
  c.amount_cents::text AS "amountCents", c.due_date::text AS "dueDate", c.cancelled_at IS NOT NULL AS cancelled,
  (${OPEN})::text AS "openCents"`;

/** Oldest due first; within a day in the order of CHARGE_KINDS. */
const CHARGE_ORDER = `c.due_date, c.period_month, array_position($KINDS::text[], c.kind), c.id`;

type Row<T> = { [K in keyof T]: T[K] extends number ? string : T[K] };

const toCharge = (row: Row<RentCharge>): RentCharge => ({ ...row, amountCents: Number(row.amountCents), openCents: Number(row.openCents) });

@Injectable()
export class FinanceService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Creates the charges of all tenancies for a month from their rent
   * components. Charges that exist already are left as they are, so running
   * a month again only adds what is missing. Returns the new charges.
   */
  generateCharges(tenantId: string, month: string): Promise<RentCharge[]> {
    return this.db.run(tenantId, async (c) => this.readCharges(c, "c.id = ANY($1::uuid[])", [await generateRentCharges(c, tenantId, month)]));
  }

  listCharges(tenantId: string, filter: ChargeFilter): Promise<RentCharge[]> {
    return this.db.run(tenantId, (c) =>
      this.readCharges(
        c,
        `($1::uuid IS NULL OR c.tenancy_id = $1) AND ($2::date IS NULL OR c.period_month = $2) AND (NOT $3 OR (${OPEN}) > 0)`,
        [filter.tenancyId ?? null, filter.month ? `${filter.month}-01` : null, filter.openOnly ?? false],
      ),
    );
  }

  /** A charge that is not owed. Only possible while no payment covers any of it. */
  cancelCharge(tenantId: string, id: string): Promise<RentCharge> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM rent_charge WHERE id = $1 FOR UPDATE", [id])).rows[0]);
      await c.query("UPDATE rent_charge SET cancelled_at = now() WHERE id = $1", [id]);
      return found((await this.readCharges(c, "c.id = $1", [id]))[0]);
    });
  }

  /**
   * Records an incoming payment and books it: bank against income per rent
   * component of the charges it covers, the rest against tenant credit.
   */
  recordPayment(tenantId: string, input: PaymentInput): Promise<Payment> {
    return this.db.run(tenantId, async (c) => {
      const tenancy = found(
        (
          await c.query<{ propertyId: string; usage: UnitUsage }>(
            `SELECT b.property_id AS "propertyId", u.usage FROM tenancy t
             JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
             WHERE t.id = $1 FOR SHARE OF t`,
            [input.tenancyId],
          )
        ).rows[0],
      );
      const open = (
        await c.query<{ id: string; kind: ChargeKind; cancelled: boolean; openCents: string }>(
          `SELECT c.id, c.kind, c.cancelled_at IS NOT NULL AS cancelled, (${OPEN})::text AS "openCents"
           FROM rent_charge c WHERE c.tenancy_id = $1 ORDER BY ${CHARGE_ORDER.replace("$KINDS", "$2")} FOR UPDATE OF c`,
          [input.tenancyId, CHARGE_KINDS],
        )
      ).rows;
      const allocations = input.allocations ? checkAllocations(input.allocations, open, input.amountCents) : oldestFirst(input.amountCents, open);

      const accounts = await accountIds(c);
      const income = new Map<string, bigint>();
      for (const a of allocations) {
        const code = incomeAccount(open.find((o) => o.id === a.chargeId)!.kind, tenancy.usage);
        income.set(code, (income.get(code) ?? 0n) + BigInt(a.amountCents));
      }
      const allocated = allocations.reduce((sum, a) => sum + a.amountCents, 0);
      const credit = BigInt(input.amountCents - allocated);
      const line = (code: string, amountCents: bigint): JournalLineInput => ({
        accountId: accounts.get(code)!,
        amountCents,
        propertyId: tenancy.propertyId,
      });
      const lines = [
        line(POSTING_ACCOUNTS.bank, BigInt(input.amountCents)),
        ...[...income].map(([code, cents]) => line(code, -cents)),
        ...(credit > 0n ? [line(POSTING_ACCOUNTS.tenantCredit, -credit)] : []),
      ];
      const entryId = await postJournalEntry(c, tenantId, { bookingDate: input.receivedOn, description: ENTRY_DESCRIPTION.payment, lines });

      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO payment (tenant_id, tenancy_id, received_on, amount_cents, reference, journal_entry_id, bank_transaction_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [tenantId, input.tenancyId, input.receivedOn, input.amountCents, input.reference ?? null, entryId, input.bankTransactionId ?? null],
        )
      ).rows[0]!.id;
      for (const a of allocations) {
        await c.query(
          "INSERT INTO payment_allocation (tenant_id, tenancy_id, payment_id, charge_id, amount_cents) VALUES ($1, $2, $3, $4, $5)",
          [tenantId, input.tenancyId, id, a.chargeId, a.amountCents],
        );
      }
      await c.query("SET CONSTRAINTS payment_allocation_within_amounts IMMEDIATE");
      return found((await this.readPayments(c, "p.id = $1", [id]))[0]);
    });
  }

  /** Books the reversing entry; the charges the payment covered are open again. */
  reversePayment(tenantId: string, id: string, bookingDate: string): Promise<Payment> {
    return this.db.run(tenantId, async (c) => {
      const payment = found(
        (
          await c.query<{ entryId: string; receivedOn: string; reversed: boolean; tenancyId: string }>(
            `SELECT journal_entry_id AS "entryId", received_on::text AS "receivedOn", reversal_entry_id IS NOT NULL AS reversed, tenancy_id AS "tenancyId"
             FROM payment WHERE id = $1`,
            [id],
          )
        ).rows[0],
      );
      // Credit changes of a tenancy run one at a time.
      await lockTenancy(c, payment.tenancyId);
      const locked = (await c.query<{ reversed: boolean }>("SELECT reversal_entry_id IS NOT NULL AS reversed FROM payment WHERE id = $1 FOR UPDATE", [id])).rows[0]!;
      if (locked.reversed) throw new ApiError("conflict");
      if (bookingDate < payment.receivedOn) throw new ApiError("validation_failed", ["bookingDate"]);
      // Lock the covered charges in canonical ID order as recordPayment does, so both see the same open amounts.
      await c.query("SELECT 1 FROM rent_charge WHERE id IN (SELECT charge_id FROM payment_allocation WHERE payment_id = $1) ORDER BY id FOR UPDATE", [id]);
      // Credit of this payment applied later was booked separately; those entries are reversed too.
      const applications = (
        await c.query<{ entryId: string; bookingDate: string }>(
          `SELECT DISTINCT a.journal_entry_id AS "entryId", je.booking_date::text AS "bookingDate"
           FROM payment_allocation a JOIN journal_entry je ON je.id = a.journal_entry_id
           WHERE a.payment_id = $1`,
          [id],
        )
      ).rows;
      for (const a of applications) {
        const appRevDate = bookingDate >= a.bookingDate ? bookingDate : a.bookingDate;
        await reverseJournalEntry(c, tenantId, a.entryId, { bookingDate: appRevDate, description: ENTRY_DESCRIPTION.creditApplicationReversal });
      }
      const reversalId = await reverseJournalEntry(c, tenantId, payment.entryId, { bookingDate, description: ENTRY_DESCRIPTION.paymentReversal });
      await c.query("UPDATE payment SET reversal_entry_id = $2 WHERE id = $1", [id, reversalId]);
      // Credit already paid back must still be covered by the payments that remain.
      if ((await lockTenancy(c, payment.tenancyId)).creditCents < 0) throw new ApiError("credit_insufficient");
      return found((await this.readPayments(c, "p.id = $1", [id]))[0]);
    });
  }

  listPayments(tenantId: string, tenancyId?: string): Promise<Payment[]> {
    return this.db.run(tenantId, (c) => this.readPayments(c, "($1::uuid IS NULL OR p.tenancy_id = $1)", [tenancyId ?? null]));
  }

  balance(tenantId: string, tenancyId: string): Promise<TenancyBalance> {
    return this.db.run(tenantId, async (c) => {
      const row = found(
        (
          await c.query<Row<TenancyBalance>>(
            `SELECT t.id AS "tenancyId",
               (SELECT coalesce(sum(c.amount_cents), 0) FROM rent_charge c WHERE c.tenancy_id = t.id AND c.cancelled_at IS NULL)::text AS "chargedCents",
               (SELECT coalesce(sum(p.amount_cents), 0) FROM payment p WHERE p.tenancy_id = t.id AND p.reversal_entry_id IS NULL)::text AS "paidCents",
               (SELECT coalesce(sum(${OPEN}), 0) FROM rent_charge c WHERE c.tenancy_id = t.id)::text AS "openCents",
               ${CREDIT}::text AS "creditCents"
             FROM tenancy t WHERE t.id = $1`,
            [tenancyId],
          )
        ).rows[0],
      );
      return {
        tenancyId: row.tenancyId,
        chargedCents: Number(row.chargedCents),
        paidCents: Number(row.paidCents),
        openCents: Number(row.openCents),
        creditCents: Number(row.creditCents),
      };
    });
  }

  private async readCharges(c: pg.PoolClient, where: string, params: unknown[]): Promise<RentCharge[]> {
    const kindsParam = `$${params.length + 1}`;
    const rows = (
      await c.query<Row<RentCharge>>(
        `SELECT ${CHARGE} FROM rent_charge c WHERE ${where} ORDER BY c.tenancy_id, ${CHARGE_ORDER.replace("$KINDS", kindsParam)}`,
        [...params, CHARGE_KINDS],
      )
    ).rows;
    return rows.map(toCharge);
  }

  private async readPayments(c: pg.PoolClient, where: string, params: unknown[]): Promise<Payment[]> {
    const rows = (
      await c.query<Row<Omit<Payment, "allocations">> & { allocations: { chargeId: string; amountCents: string }[] }>(
        `SELECT p.id, p.tenancy_id AS "tenancyId", p.received_on::text AS "receivedOn", p.amount_cents::text AS "amountCents",
                p.reference, p.reversal_entry_id IS NOT NULL AS reversed, p.bank_transaction_id AS "bankTransactionId",
                CASE WHEN p.reversal_entry_id IS NOT NULL THEN '0'
                     ELSE (p.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = p.id), 0))::text
                END AS "unallocatedCents",
                coalesce((SELECT jsonb_agg(jsonb_build_object('chargeId', s.charge_id, 'amountCents', s.net::text) ORDER BY s.charge_id)
                          FROM (SELECT a.charge_id, sum(a.amount_cents) AS net FROM payment_allocation a WHERE a.payment_id = p.id GROUP BY a.charge_id HAVING sum(a.amount_cents) > 0) s), '[]') AS allocations
         FROM payment p WHERE ${where} ORDER BY p.received_on, p.created_at, p.id`,
        params,
      )
    ).rows;
    return rows.map((row) => ({
      ...row,
      amountCents: Number(row.amountCents),
      unallocatedCents: Number(row.unallocatedCents),
      allocations: row.allocations.map((a) => ({ chargeId: a.chargeId, amountCents: Number(a.amountCents) })),
    }));
  }

  /** Lists recorded payment reminders for a tenancy (newest first). */
  listReminders(tenantId: string, tenancyId: string): Promise<PaymentReminderRecord[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [tenancyId])).rows[0]);
      const rows = (
        await c.query<{
          id: string;
          tenancyId: string;
          level: DunningLevel;
          issuedOn: string;
          payUntil: string;
          feeCents: string;
          totalOpenCents: string;
          items: PaymentReminderItem[];
          note: string | null;
          createdAt: string;
        }>(
          `SELECT id, tenancy_id AS "tenancyId", level, issued_on::text AS "issuedOn", pay_until::text AS "payUntil",
                  fee_cents::text AS "feeCents", total_open_cents::text AS "totalOpenCents", items, note,
                  created_at::text AS "createdAt"
           FROM payment_reminder WHERE tenancy_id = $1 ORDER BY issued_on DESC, created_at DESC`,
          [tenancyId],
        )
      ).rows;
      return rows.map((r) => ({ ...r, feeCents: Number(r.feeCents), totalOpenCents: Number(r.totalOpenCents) }));
    });
  }

  /** Gets a single recorded payment reminder snapshot. */
  getReminder(tenantId: string, id: string): Promise<PaymentReminderRecord> {
    return this.db.run(tenantId, async (c) => {
      const r = found(
        (
          await c.query<{
            id: string;
            tenancyId: string;
            level: DunningLevel;
            issuedOn: string;
            payUntil: string;
            feeCents: string;
            totalOpenCents: string;
            items: PaymentReminderItem[];
            note: string | null;
            createdAt: string;
          }>(
            `SELECT id, tenancy_id AS "tenancyId", level, issued_on::text AS "issuedOn", pay_until::text AS "payUntil",
                    fee_cents::text AS "feeCents", total_open_cents::text AS "totalOpenCents", items, note,
                    created_at::text AS "createdAt"
             FROM payment_reminder WHERE id = $1`,
            [id],
          )
        ).rows[0],
      );
      return { ...r, feeCents: Number(r.feeCents), totalOpenCents: Number(r.totalOpenCents) };
    });
  }

  /** Snapshots overdue open charges of a tenancy and records a payment reminder (level 1..3). */
  recordReminder(tenantId: string, tenancyId: string, input: PaymentReminderInput): Promise<PaymentReminderRecord> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [tenancyId])).rows[0]);
      const overdue = (await this.readCharges(c, "c.tenancy_id = $1 AND c.cancelled_at IS NULL AND c.due_date < $2::date", [tenancyId, input.issuedOn])).filter(
        (ch) => ch.openCents > 0,
      );
      if (overdue.length === 0) throw new ApiError("conflict");
      const items: PaymentReminderItem[] = overdue.map((ch) => ({
        chargeId: ch.id,
        dueDate: ch.dueDate,
        kind: ch.kind,
        month: ch.month,
        amountCents: ch.openCents,
      }));
      const totalOpenCents = items.reduce((sum, item) => sum + item.amountCents, 0);
      const inserted = (
        await c.query<{ id: string; createdAt: string }>(
          `INSERT INTO payment_reminder (tenant_id, tenancy_id, level, issued_on, pay_until, fee_cents, total_open_cents, items, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
           RETURNING id, created_at::text AS "createdAt"`,
          [tenantId, tenancyId, input.level, input.issuedOn, input.payUntil, input.feeCents, totalOpenCents, JSON.stringify(items), input.note ?? null],
        )
      ).rows[0]!;
      return {
        id: inserted.id,
        tenancyId,
        level: input.level,
        issuedOn: input.issuedOn,
        payUntil: input.payUntil,
        feeCents: input.feeCents,
        totalOpenCents,
        items,
        note: input.note ?? null,
        createdAt: inserted.createdAt,
      };
    });
  }

  /** Deletes a recorded payment reminder. */
  deleteReminder(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      const res = await c.query("DELETE FROM payment_reminder WHERE id = $1", [id]);
      if (res.rowCount === 0) throw new ApiError("not_found");
    });
  }
}

type OpenCharge = { id: string; cancelled: boolean; openCents: string };

/** Explicit allocations: every charge must be unique, belong to the tenancy, be in force, have enough open, and not exceed the payment. */
function checkAllocations(requested: { chargeId: string; amountCents: number }[], charges: OpenCharge[], paymentAmountCents: number) {
  const seen = new Set<string>();
  let total = 0;
  requested.forEach((a, i) => {
    if (seen.has(a.chargeId)) throw new ApiError("validation_failed", ["allocations"]);
    seen.add(a.chargeId);
    total += a.amountCents;
    const charge = charges.find((ch) => ch.id === a.chargeId);
    if (!charge) throw new ApiError("not_found", [`allocations.${i}.chargeId`]);
    if (charge.cancelled || a.amountCents > Number(charge.openCents)) {
      throw new ApiError("allocation_exceeds_open_amount", [`allocations.${i}.amountCents`]);
    }
  });
  if (total > paymentAmountCents) throw new ApiError("validation_failed", ["allocations"]);
  return requested;
}

/** Covers the open charges in the order given until the amount is used up. */
function oldestFirst(amountCents: number, charges: OpenCharge[]) {
  const result: { chargeId: string; amountCents: number }[] = [];
  let left = amountCents;
  for (const charge of charges) {
    const open = Number(charge.openCents);
    if (left === 0) break;
    if (charge.cancelled || open <= 0) continue;
    const take = Math.min(open, left);
    result.push({ chargeId: charge.id, amountCents: take });
    left -= take;
  }
  return result;
}

async function accountIds(c: pg.PoolClient): Promise<Map<string, string>> {
  const codes = [POSTING_ACCOUNTS.bank, POSTING_ACCOUNTS.tenantCredit, ...INCOME_ACCOUNTS];
  const rows = (await c.query<{ code: string; id: string }>("SELECT code, id FROM account WHERE code = ANY($1::text[])", [codes])).rows;
  const map = new Map(rows.map((r) => [r.code, r.id]));
  const missing = codes.filter((code) => !map.has(code));
  if (missing.length) throw new Error(`Chart of accounts lacks ${missing.join(", ")}`);
  return map;
}
