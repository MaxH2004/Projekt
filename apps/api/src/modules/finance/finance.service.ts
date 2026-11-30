import { Injectable } from "@nestjs/common";
import type { ChargeGenerationResult, PaymentAssignment, RentCharge, RentComponentKind } from "@hv/contracts";
import { postJournalEntry } from "@hv/db";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";
import { allocatePayment, monthlyCharge, monthPeriod, type AmountVersion } from "./charges.js";

/** Accounts of the posting rules in ADR 0003 (SKR 04 rental chart). */
const ACCOUNT = { bank: "180000", baseRent: "410500", advances: "410800" } as const;
const INCOME_ACCOUNT: Record<RentComponentKind, string> = {
  base_rent: ACCOUNT.baseRent,
  operating_cost_advance: ACCOUNT.advances,
  heating_cost_advance: ACCOUNT.advances,
};
/** Order of components within a month, used for stable output. */
const KIND_ORDER = "array_position(ARRAY['base_rent', 'operating_cost_advance', 'heating_cost_advance'], c.kind)";

const CHARGE = `c.id, c.tenancy_id AS "tenancyId", to_char(c.month, 'YYYY-MM') AS month, c.kind,
  c.amount_cents::text AS amount, coalesce(paid.cents, 0)::text AS paid`;
const PAID = `LEFT JOIN LATERAL (SELECT sum(a.amount_cents) AS cents FROM payment_allocation a WHERE a.rent_charge_id = c.id) paid ON true`;

interface ChargeRow {
  id: string;
  tenancyId: string;
  month: string;
  kind: RentComponentKind;
  amount: string;
  paid: string;
}

const toCharge = (row: ChargeRow): RentCharge => ({
  id: row.id,
  tenancyId: row.tenancyId,
  month: row.month,
  kind: row.kind,
  amountCents: Number(row.amount),
  paidCents: Number(row.paid),
  openCents: Number(row.amount) - Number(row.paid),
});

@Injectable()
export class FinanceService {
  constructor(private readonly db: TenantDb) {}

  /** Creates the missing charges of `month` (YYYY-MM) for every tenancy that covers a day of it. */
  generateCharges(tenantId: string, month: string): Promise<ChargeGenerationResult> {
    const period = monthPeriod(month);
    return this.db.run(tenantId, async (c) => {
      const tenancies = (
        await c.query<{ id: string; from: string; to: string | null }>(
          `SELECT id, lower(term)::text AS from, (upper(term) - 1)::text AS to
           FROM tenancy WHERE term && daterange($1::date, $2::date, '[]')`,
          [period.from, period.to],
        )
      ).rows;
      const components = (
        await c.query<{ tenancy_id: string; kind: RentComponentKind; amount: string; from: string; to: string | null }>(
          `SELECT tenancy_id, kind, amount_cents::text AS amount, lower(valid)::text AS from, (upper(valid) - 1)::text AS to
           FROM rent_component WHERE valid && daterange($1::date, $2::date, '[]') AND tenancy_id = ANY($3::uuid[])`,
          [period.from, period.to, tenancies.map((t) => t.id)],
        )
      ).rows;

      let created = 0;
      for (const tenancy of tenancies) {
        const byKind = new Map<RentComponentKind, AmountVersion[]>();
        for (const row of components.filter((r) => r.tenancy_id === tenancy.id)) {
          byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), { from: row.from, to: row.to, amountCents: BigInt(row.amount) }]);
        }
        for (const [kind, versions] of byKind) {
          const amount = monthlyCharge(month, tenancy, versions);
          if (amount === 0n) continue;
          const inserted = await c.query(
            `INSERT INTO rent_charge (tenant_id, tenancy_id, month, kind, amount_cents) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (tenancy_id, month, kind) DO NOTHING`,
            [tenantId, tenancy.id, period.from, kind, amount.toString()],
          );
          created += inserted.rowCount ?? 0;
        }
      }
      return { created };
    });
  }

  /** Charges with paid and open amounts, oldest first. */
  listCharges(tenantId: string, filter: { tenancyId?: string; openOnly: boolean }): Promise<RentCharge[]> {
    return this.db.run(tenantId, async (c) => {
      if (filter.tenancyId) found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [filter.tenancyId])).rows[0]);
      const rows = (
        await c.query<ChargeRow>(
          `SELECT ${CHARGE} FROM rent_charge c ${PAID}
           WHERE ($1::uuid IS NULL OR c.tenancy_id = $1)
             AND (NOT $2 OR c.amount_cents > coalesce(paid.cents, 0))
           ORDER BY c.month, c.tenancy_id, ${KIND_ORDER}`,
          [filter.tenancyId ?? null, filter.openOnly],
        )
      ).rows;
      return rows.map(toCharge);
    });
  }

  /**
   * Assigns an incoming bank transaction to a tenancy: allocates it to the
   * open charges and posts it to the ledger (ADR 0003).
   */
  assignTransaction(tenantId: string, transactionId: string, tenancyId: string): Promise<PaymentAssignment> {
    return this.db.run(tenantId, async (c) => {
      const tx = found(
        (
          await c.query<{ amount: string; booking_date: string; remittance_info: string; counterparty_name: string | null; tenancy_id: string | null }>(
            `SELECT amount_cents::text AS amount, booking_date::text, remittance_info, counterparty_name, tenancy_id
             FROM bank_transaction WHERE id = $1 FOR UPDATE`,
            [transactionId],
          )
        ).rows[0],
      );
      const amount = BigInt(tx.amount);
      if (tx.tenancy_id !== null || amount <= 0n) throw new ApiError("transaction_not_assignable");

      // Locking the tenancy serializes assignments to it, so each one sees the allocations of the others.
      const { property_id: propertyId } = found(
        (
          await c.query<{ property_id: string }>(
            `SELECT b.property_id FROM tenancy t JOIN unit u ON u.id = t.unit_id JOIN building b ON b.id = u.building_id
             WHERE t.id = $1 FOR UPDATE OF t`,
            [tenancyId],
          )
        ).rows[0],
      );

      const open = (
        await c.query<ChargeRow>(`SELECT ${CHARGE} FROM rent_charge c ${PAID} WHERE c.tenancy_id = $1 ORDER BY c.month, ${KIND_ORDER}`, [tenancyId])
      ).rows.map((row) => ({ id: row.id, month: row.month, kind: row.kind, openCents: BigInt(row.amount) - BigInt(row.paid) }));

      const allocations = allocatePayment(amount, open);
      if (allocations === null) throw new ApiError("payment_exceeds_open_items");

      const accounts = await this.accountIds(c);
      const credit = new Map<string, bigint>();
      for (const a of allocations) {
        const account = INCOME_ACCOUNT[open.find((o) => o.id === a.chargeId)!.kind];
        credit.set(account, (credit.get(account) ?? 0n) + a.amountCents);
      }
      const journalEntryId = await postJournalEntry(c, tenantId, {
        bookingDate: tx.booking_date,
        // User data, never generated text: remittance, else counterparty, else the transaction's id.
        description: tx.remittance_info.trim() || tx.counterparty_name?.trim() || transactionId,
        lines: [
          { accountId: accounts.get(ACCOUNT.bank)!, amountCents: amount, propertyId },
          ...[ACCOUNT.baseRent, ACCOUNT.advances]
            .filter((code) => credit.has(code))
            .map((code) => ({ accountId: accounts.get(code)!, amountCents: -credit.get(code)!, propertyId })),
        ],
      });

      for (const a of allocations) {
        await c.query("INSERT INTO payment_allocation (tenant_id, bank_transaction_id, rent_charge_id, amount_cents) VALUES ($1, $2, $3, $4)", [
          tenantId,
          transactionId,
          a.chargeId,
          a.amountCents.toString(),
        ]);
      }
      await c.query("UPDATE bank_transaction SET tenancy_id = $2, journal_entry_id = $3 WHERE id = $1", [transactionId, tenancyId, journalEntryId]);
      await c.query("SET CONSTRAINTS payment_allocation_totals IMMEDIATE");

      return {
        transactionId,
        tenancyId,
        journalEntryId,
        allocations: allocations.map((a) => ({ chargeId: a.chargeId, amountCents: Number(a.amountCents) })),
      };
    });
  }

  private async accountIds(c: pg.PoolClient): Promise<Map<string, string>> {
    const codes = Object.values(ACCOUNT);
    const rows = (await c.query<{ id: string; code: string }>("SELECT id, code FROM account WHERE code = ANY($1::text[])", [codes])).rows;
    // Every organization gets the chart at registration; a missing account is a broken setup.
    if (rows.length !== codes.length) throw new Error(`Chart of accounts lacks one of ${codes.join(", ")}`);
    return new Map(rows.map((r) => [r.code, r.id]));
  }
}
