import { Injectable } from "@nestjs/common";
import type { CreditRefund, CreditRefundReason, UnitUsage } from "@hv/contracts";
import { applyTenancyCredit, postJournalEntry, reverseJournalEntry } from "@hv/db";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";
import { ENTRY_DESCRIPTION, POSTING_ACCOUNTS, SETTLEMENT_REFUND_ACCOUNT } from "./posting-rules.js";

/**
 * Credit of a tenancy: what payments in force did not cover, less overpayments
 * paid back. Settlement credits are separate; they come from a statement.
 */
export const CREDIT = `(
  (SELECT coalesce(sum(p.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a WHERE a.payment_id = p.id), 0)), 0)
   FROM payment p WHERE p.tenancy_id = t.id AND p.reversal_entry_id IS NULL)
  - (SELECT coalesce(sum(r.amount_cents), 0) FROM credit_refund r
     WHERE r.tenancy_id = t.id AND r.reason = 'overpayment' AND r.reversal_entry_id IS NULL))`;


export interface RefundInput {
  tenancyId: string;
  reason: CreditRefundReason;
  settlementId?: string | null;
  amountCents?: number | null;
  paidOn: string;
  bankTransactionId?: string;
}

const REFUND = `r.id, r.tenancy_id AS "tenancyId", r.reason, r.settlement_id AS "settlementId", r.amount_cents::text AS "amountCents",
  r.paid_on::text AS "paidOn", r.bank_transaction_id AS "bankTransactionId", r.reversal_entry_id IS NOT NULL AS reversed`;

type RefundRow = Omit<CreditRefund, "amountCents"> & { amountCents: string };
const formatRefund = (row: RefundRow): CreditRefund => ({ ...row, amountCents: Number(row.amountCents) });

@Injectable()
export class CreditService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Covers open charges of the tenancy, oldest first, with its credit. For each
   * payment whose credit is used, one entry moves the amount from tenant
   * credit to income. Returns the amount applied.
   */
  applyCredit(tenantId: string, tenancyId: string, bookingDate: string): Promise<{ appliedCents: number }> {
    return this.db.run(tenantId, async (c) => {
      await lockTenancy(c, tenancyId);
      return { appliedCents: await applyTenancyCredit(c, tenantId, tenancyId, bookingDate) };
    });
  }

  /**
   * Pays money back to a tenant from the bank: an overpayment against tenant
   * credit, or a settlement credit against settlement income.
   */
  refund(tenantId: string, input: RefundInput): Promise<CreditRefund> {
    return this.db.run(tenantId, async (c) => {
      let amount: number;
      let debitCode: string;
      let tenancy: { propertyId: string; usage: UnitUsage; creditCents: number };
      if (input.reason === "overpayment") {
        tenancy = await lockTenancy(c, input.tenancyId);
        amount = input.amountCents ?? 0;
        if (amount > tenancy.creditCents) throw new ApiError("credit_insufficient", ["amountCents"]);
        debitCode = POSTING_ACCOUNTS.tenantCredit;
      } else {
        // Acquire settlement lock BEFORE tenancy lock to match SettlementService.correct (settlement -> tenancy).
        const statement = found(
          (
            await c.query<{ balance: string }>(
              `SELECT coalesce(st.delta_balance_cents, st.balance_cents)::text AS balance
               FROM settlement_statement st JOIN settlement s ON s.id = st.settlement_id
               WHERE st.settlement_id = $1 AND st.tenancy_id = $2
                 AND s.cancelled_at IS NULL AND s.superseded_at IS NULL FOR SHARE OF s`,
              [input.settlementId, input.tenancyId],
            )
          ).rows[0],
        );
        tenancy = await lockTenancy(c, input.tenancyId);
        amount = -Number(statement.balance);
        if (amount <= 0) throw new ApiError("credit_insufficient", ["settlementId"]);
        if (input.amountCents && input.amountCents !== amount) throw new ApiError("validation_failed", ["amountCents"]);
        debitCode = SETTLEMENT_REFUND_ACCOUNT;
      }
      const accounts = await accountIds(c, [debitCode, POSTING_ACCOUNTS.bank]);
      const entryId = await postJournalEntry(c, tenantId, {
        bookingDate: input.paidOn,
        description: ENTRY_DESCRIPTION.creditRefund,
        lines: [
          { accountId: accounts.get(debitCode)!, amountCents: BigInt(amount), propertyId: tenancy.propertyId },
          { accountId: accounts.get(POSTING_ACCOUNTS.bank)!, amountCents: -BigInt(amount) },
        ],
      });
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO credit_refund (tenant_id, tenancy_id, reason, settlement_id, amount_cents, paid_on, bank_transaction_id, journal_entry_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [tenantId, input.tenancyId, input.reason, input.settlementId ?? null, amount, input.paidOn, input.bankTransactionId ?? null, entryId],
        )
      ).rows[0]!.id;
      return formatRefund(found((await c.query<RefundRow>(`SELECT ${REFUND} FROM credit_refund r WHERE r.id = $1`, [id])).rows[0]));
    });
  }

  reverseRefund(tenantId: string, id: string, bookingDate: string): Promise<CreditRefund> {
    return this.db.run(tenantId, async (c) => {
      const target = found(
        (
          await c.query<{ tenancyId: string; settlementId: string | null }>(
            `SELECT tenancy_id AS "tenancyId", settlement_id AS "settlementId" FROM credit_refund WHERE id = $1`,
            [id],
          )
        ).rows[0],
      );
      if (target.settlementId) {
        await c.query("SELECT 1 FROM settlement WHERE id = $1 FOR SHARE", [target.settlementId]);
      }
      await lockTenancy(c, target.tenancyId);
      const refund = found(
        (
          await c.query<{ entryId: string; paidOn: string; reversed: boolean }>(
            `SELECT journal_entry_id AS "entryId", paid_on::text AS "paidOn", reversal_entry_id IS NOT NULL AS reversed FROM credit_refund WHERE id = $1 FOR UPDATE`,
            [id],
          )
        ).rows[0],
      );
      if (refund.reversed) throw new ApiError("conflict");
      if (bookingDate < refund.paidOn) throw new ApiError("validation_failed", ["bookingDate"]);
      const reversal = await reverseJournalEntry(c, tenantId, refund.entryId, { bookingDate, description: ENTRY_DESCRIPTION.creditRefundReversal });
      await c.query("UPDATE credit_refund SET reversal_entry_id = $2 WHERE id = $1", [id, reversal]);
      return formatRefund(found((await c.query<RefundRow>(`SELECT ${REFUND} FROM credit_refund r WHERE r.id = $1`, [id])).rows[0]));
    });
  }

  listRefunds(tenantId: string, tenancyId: string): Promise<CreditRefund[]> {
    return this.db.run(tenantId, async (c) =>
      (await c.query<RefundRow>(`SELECT ${REFUND} FROM credit_refund r WHERE r.tenancy_id = $1 ORDER BY r.paid_on, r.created_at`, [tenancyId])).rows.map(formatRefund),
    );
  }
}

/** Serialises credit changes of one tenancy and returns its property and credit. */
export async function lockTenancy(c: pg.PoolClient, tenancyId: string): Promise<{ propertyId: string; usage: UnitUsage; creditCents: number }> {
  const row = found(
    (
      await c.query<{ propertyId: string; usage: UnitUsage; credit: string }>(
        `SELECT b.property_id AS "propertyId", u.usage, ${CREDIT}::text AS credit FROM tenancy t
         JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
         WHERE t.id = $1 FOR UPDATE OF t`,
        [tenancyId],
      )
    ).rows[0],
  );
  return { propertyId: row.propertyId, usage: row.usage, creditCents: Number(row.credit) };
}

async function accountIds(c: pg.PoolClient, codes: readonly string[]): Promise<Map<string, string>> {
  const rows = (await c.query<{ code: string; id: string }>("SELECT code, id FROM account WHERE code = ANY($1::text[])", [codes])).rows;
  const map = new Map(rows.map((r) => [r.code, r.id]));
  const missing = codes.filter((code) => !map.has(code));
  if (missing.length) throw new Error(`Chart of accounts lacks ${missing.join(", ")}`);
  return map;
}
