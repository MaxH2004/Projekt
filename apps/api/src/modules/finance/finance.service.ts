import { Injectable } from "@nestjs/common";
import type { ChargeGenerationResult, LedgerAccount, PaymentAssignment, RentItem, TenancyBalance, TransactionPosting, UndoResult } from "@hv/contracts";
import { assignToTenancy, FinanceError, generateCharges, postToAccount, undoAssignment, type ItemMove } from "@hv/db";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";

/** Owed and paid per item (tenancy, month, component), from charges and allocations. */
const ITEMS = `
  SELECT o.tenancy_id, o.month, o.kind, o.owed, coalesce(p.paid, 0) AS paid
  FROM (SELECT tenancy_id, month, kind, sum(amount_cents) AS owed FROM rent_charge GROUP BY 1, 2, 3) o
  LEFT JOIN (SELECT tenancy_id, month, kind, sum(amount_cents) AS paid FROM payment_allocation GROUP BY 1, 2, 3) p
    USING (tenancy_id, month, kind)`;

const toMoves = (moves: readonly ItemMove[]) => moves.map((m) => ({ month: m.month, kind: m.kind, amountCents: Number(m.amountCents) }));

@Injectable()
export class FinanceService {
  constructor(private readonly db: TenantDb) {}

  /** Creates missing charges of `month` and corrects existing ones to the current rent data. */
  generateCharges(tenantId: string, month: string): Promise<ChargeGenerationResult> {
    return this.run(tenantId, (c) => generateCharges(c, tenantId, month));
  }

  /** Items oldest first; `openOnly` leaves out what is fully paid or owed nothing after corrections. */
  listItems(tenantId: string, filter: { tenancyId?: string; openOnly: boolean }): Promise<RentItem[]> {
    return this.db.run(tenantId, async (c) => {
      if (filter.tenancyId) found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [filter.tenancyId])).rows[0]);
      const rows = (
        await c.query<{ tenancyId: string; month: string; kind: RentItem["kind"]; owed: string; paid: string }>(
          `SELECT i.tenancy_id AS "tenancyId", to_char(i.month, 'YYYY-MM') AS month, i.kind, i.owed::text, i.paid::text
           FROM (${ITEMS}) i
           WHERE ($1::uuid IS NULL OR i.tenancy_id = $1) AND (NOT $2 OR i.owed > i.paid) AND (i.owed <> 0 OR i.paid <> 0)
           ORDER BY i.month, i.tenancy_id, array_position(ARRAY['base_rent', 'operating_cost_advance', 'heating_cost_advance'], i.kind)`,
          [filter.tenancyId ?? null, filter.openOnly],
        )
      ).rows;
      return rows.map((r) => ({
        tenancyId: r.tenancyId,
        month: r.month,
        kind: r.kind,
        owedCents: Number(r.owed),
        paidCents: Number(r.paid),
        openCents: Number(r.owed) - Number(r.paid),
      }));
    });
  }

  accounts(tenantId: string): Promise<LedgerAccount[]> {
    return this.db.run(tenantId, async (c) => (await c.query<LedgerAccount>("SELECT code, name, type FROM account ORDER BY code")).rows);
  }

  balance(tenantId: string, tenancyId: string): Promise<TenancyBalance> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [tenancyId])).rows[0]);
      const row = (
        await c.query<{ owed: string; paid: string; received: string }>(
          `SELECT (SELECT coalesce(sum(amount_cents), 0) FROM rent_charge WHERE tenancy_id = $1)::text AS owed,
                  (SELECT coalesce(sum(amount_cents), 0) FROM payment_allocation WHERE tenancy_id = $1)::text AS paid,
                  (SELECT coalesce(sum(t.amount_cents), 0) FROM transaction_assignment a JOIN bank_transaction t ON t.id = a.bank_transaction_id
                   WHERE a.tenancy_id = $1 AND a.reversed_at IS NULL)::text AS received`,
          [tenancyId],
        )
      ).rows[0]!;
      const [owed, paid, received] = [Number(row.owed), Number(row.paid), Number(row.received)];
      return { tenancyId, owedCents: owed, paidCents: paid, openCents: owed - paid, creditCents: received - paid };
    });
  }

  assign(
    tenantId: string,
    transactionId: string,
    input: { tenancyId: string; designation?: { month: string; kind: RentItem["kind"]; amountCents: number }[] },
  ): Promise<PaymentAssignment> {
    return this.run(tenantId, async (c) => {
      const designation = input.designation?.map((d) => ({ ...d, amountCents: BigInt(d.amountCents) }));
      const result = await assignToTenancy(c, tenantId, transactionId, input.tenancyId, designation);
      return {
        assignmentId: result.assignmentId,
        transactionId,
        tenancyId: input.tenancyId,
        journalEntryId: result.journalEntryId,
        allocations: toMoves(result.allocations),
        creditCents: Number(result.creditCents),
      };
    });
  }

  post(tenantId: string, transactionId: string, input: { accountCode: string; propertyId?: string | null }): Promise<TransactionPosting> {
    return this.run(tenantId, async (c) => ({ transactionId, ...(await postToAccount(c, tenantId, transactionId, input.accountCode, input.propertyId ?? null)) }));
  }

  undo(tenantId: string, assignmentId: string): Promise<UndoResult> {
    return this.run(tenantId, (c) => undoAssignment(c, tenantId, assignmentId));
  }

  /** Runs a finance operation and turns its refusals into API errors. */
  private async run<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    try {
      return await this.db.run(tenantId, fn);
    } catch (err) {
      if (err instanceof FinanceError) throw new ApiError(err.code);
      throw err;
    }
  }
}
