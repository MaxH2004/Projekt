import { Injectable } from "@nestjs/common";
import type {
  AnlageVEntry,
  AnlageVLineKey,
  AnlageVLineSummary,
  AnlageVPropertyReport,
  AnlageVReport,
  OperatingCostCategoryKey,
  Section35aExpenseItem,
  Section35aReport,
  Section35aTenancyShare,
  SettlementResult,
} from "@hv/contracts";
import { ENTRY_DESCRIPTION, incomeAccount, POSTING_ACCOUNTS, type ChargeKind, type UnitUsage } from "@hv/db";
import type pg from "pg";
import { found, TenantDb } from "../../common/tenant-db.js";
import { ANLAGE_V_ACCOUNT_MAP, formatAnlageVCsv, lineOrder } from "./anlage-v-mapping.js";

const CREDIT_DESCRIPTIONS = [
  ENTRY_DESCRIPTION.payment,
  ENTRY_DESCRIPTION.paymentReversal,
  ENTRY_DESCRIPTION.creditApplied,
  ENTRY_DESCRIPTION.creditApplicationReversal,
  ENTRY_DESCRIPTION.creditReleased,
  ENTRY_DESCRIPTION.creditRefund,
  ENTRY_DESCRIPTION.creditRefundReversal,
] as const;

const RECURRING_KINDS: readonly ChargeKind[] = ["base_rent", "operating_cost_advance", "heating_cost_advance"];

@Injectable()
export class TaxService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Computes the § 21 EStG / Anlage V summary for a calendar year per property,
   * applying the proposals in docs/domain-rules/review-tax-adviser.md:
   * - T2: recurring rent payments received within ±10 days of 1 January count
   *   in the year of the December/January month they cover.
   * - T4 (Proposal C): unrefunded tenant credit counts in the year received,
   *   with later credit application/release cancelling out in the tax view.
   * - T8: every sum is backed by its itemized entries.
   */
  anlageV(tenantId: string, year: number, propertyId?: string): Promise<AnlageVReport> {
    return this.db.run(tenantId, (c) => this.computeAnlageV(c, year, propertyId));
  }

  private async computeAnlageV(c: pg.PoolClient, year: number, propertyId?: string): Promise<AnlageVReport> {
    if (propertyId) found((await c.query("SELECT 1 FROM property WHERE id = $1", [propertyId])).rows[0]);
      const from = `${year}-01-01`;
      const to = `${year}-12-31`;
      const byProperty = new Map<string | null, AnlageVEntry[]>();
      const push = (propId: string | null, entry: AnlageVEntry) => {
        const list = byProperty.get(propId) ?? [];
        list.push(entry);
        byProperty.set(propId, list);
      };

      // 1. Base cash-basis income and expense ledger lines booked in `year`.
      const ledgerRows = (
        await c.query<{
          entryId: string;
          bookingDate: string;
          description: string;
          propertyId: string | null;
          code: string;
          type: "income" | "expense";
          amount: string;
        }>(
          `SELECT e.id AS "entryId", e.booking_date::text AS "bookingDate", e.description,
                  l.property_id AS "propertyId", a.code, a.type, l.amount_cents::text AS amount
           FROM journal_line l
           JOIN journal_entry e ON e.id = l.entry_id
           JOIN account a ON a.id = l.account_id
           WHERE e.booking_date BETWEEN $1::date AND $2::date
             AND a.type IN ('income', 'expense')
             AND ($3::uuid IS NULL OR l.property_id = $3)
           ORDER BY e.booking_date, e.created_at, a.code, l.id`,
          [from, to, propertyId ?? null],
        )
      ).rows;

      for (const row of ledgerRows) {
        const mapped = ANLAGE_V_ACCOUNT_MAP[row.code];
        const lineKey: AnlageVLineKey = mapped ? mapped.lineKey : row.type === "income" ? "rent_other_rooms" : "administration_and_other";
        const signed = row.type === "income" ? -Number(BigInt(row.amount)) : Number(BigInt(row.amount));
        push(row.propertyId, {
          bookingDate: row.bookingDate,
          effectiveDate: row.bookingDate,
          accountCode: row.code,
          lineKey,
          type: row.type,
          amountCents: signed,
          description: row.description,
          adjustment: "none",
          entryId: row.entryId,
        });
      }

      // 2. T4 Proposal C: net tenant credit movements on 350000 in `year`.
      // Credits on 350000 (negative ledger amount) add unallocated cash received
      // in `year`; debits (positive ledger amount) remove credit applied to income
      // (preventing double-counting) or refunded back to the tenant.
      const creditRows = (
        await c.query<{
          entryId: string;
          bookingDate: string;
          description: string;
          propertyId: string | null;
          amount: string;
        }>(
          `SELECT e.id AS "entryId", e.booking_date::text AS "bookingDate", e.description,
                  l.property_id AS "propertyId", l.amount_cents::text AS amount
           FROM journal_line l
           JOIN journal_entry e ON e.id = l.entry_id
           JOIN account a ON a.id = l.account_id
           WHERE e.booking_date BETWEEN $1::date AND $2::date
             AND a.code = $3
             AND e.description = ANY($4::text[])
             AND ($5::uuid IS NULL OR l.property_id = $5)
           ORDER BY e.booking_date, e.created_at, l.id`,
          [from, to, POSTING_ACCOUNTS.tenantCredit, CREDIT_DESCRIPTIONS, propertyId ?? null],
        )
      ).rows;

      for (const row of creditRows) {
        const amountCents = -Number(BigInt(row.amount));
        push(row.propertyId, {
          bookingDate: row.bookingDate,
          effectiveDate: row.bookingDate,
          accountCode: POSTING_ACCOUNTS.tenantCredit,
          lineKey: "unallocated_tenant_credit",
          type: "income",
          amountCents,
          description: row.description,
          adjustment: amountCents >= 0 ? "tenant_credit_received" : "tenant_credit_applied_or_refunded",
          entryId: row.entryId,
        });
      }

      // 3. T2: § 11 (1) sentence 2 EStG turn-of-year ±10 day window for recurring monthly rent.
      // Includes cross-year reversed payments so Year 1 shifts out and Year 2 nets against the reversal,
      // and splits allocations booked in the receipt year vs later years so mixed-year releases/applications
      // shift against the exact account they occupied in the receipt year.
      const prevYear = year - 1;
      const nextYear = year + 1;
      const toyRows = (
        await c.query<{
          entryId: string;
          receivedOn: string;
          periodMonth: string;
          kind: ChargeKind;
          usage: UnitUsage;
          propertyId: string;
          amount: string;
          incomeYearAmount: string;
        }>(
          `SELECT p.journal_entry_id AS "entryId", p.received_on::text AS "receivedOn",
                  ch.period_month::text AS "periodMonth", ch.kind, u.usage,
                  b.property_id AS "propertyId", sum(a.amount_cents)::text AS amount,
                  coalesce(sum(a.amount_cents) FILTER (
                    WHERE a.journal_entry_id IS NULL OR extract(year FROM je.booking_date) = extract(year FROM p.received_on)
                  ), 0)::text AS "incomeYearAmount"
           FROM payment p
           LEFT JOIN journal_entry rev ON rev.id = p.reversal_entry_id
           JOIN payment_allocation a ON a.payment_id = p.id
           LEFT JOIN journal_entry je ON je.id = a.journal_entry_id
           JOIN rent_charge ch ON ch.id = a.charge_id
           JOIN tenancy t ON t.id = p.tenancy_id
           JOIN unit u ON u.id = t.unit_id
           JOIN building b ON b.id = u.building_id
           WHERE (p.reversal_entry_id IS NULL OR extract(year FROM rev.booking_date) <> extract(year FROM p.received_on))
             AND ch.kind = ANY($1::text[])
             AND ($2::uuid IS NULL OR b.property_id = $2)
             AND (
               (p.received_on BETWEEN $3::date AND $4::date AND ch.period_month = $5::date)
               OR (p.received_on BETWEEN $6::date AND $7::date AND ch.period_month = $8::date)
               OR (p.received_on BETWEEN $9::date AND $10::date AND ch.period_month = $11::date)
               OR (p.received_on BETWEEN $12::date AND $13::date AND ch.period_month = $14::date)
             )
           GROUP BY p.id, p.journal_entry_id, p.received_on, ch.id, ch.period_month, ch.kind, u.usage, b.property_id
           HAVING sum(a.amount_cents) > 0
               OR coalesce(sum(a.amount_cents) FILTER (
                    WHERE a.journal_entry_id IS NULL OR extract(year FROM je.booking_date) = extract(year FROM p.received_on)
                  ), 0) > 0
           ORDER BY p.received_on, p.id, ch.id`,
          [
            RECURRING_KINDS,
            propertyId ?? null,
            // Shift IN from prior late Dec -> Jan of `year`
            `${prevYear}-12-22`, `${prevYear}-12-31`, `${year}-01-01`,
            // Shift IN from next early Jan -> Dec of `year`
            `${nextYear}-01-01`, `${nextYear}-01-10`, `${year}-12-01`,
            // Shift OUT from current early Jan -> Dec of `prevYear`
            `${year}-01-01`, `${year}-01-10`, `${prevYear}-12-01`,
            // Shift OUT from current late Dec -> Jan of `nextYear`
            `${year}-12-22`, `${year}-12-31`, `${nextYear}-01-01`,
          ],
        )
      ).rows;

      for (const row of toyRows) {
        const netAmount = Number(BigInt(row.amount));
        const incomeYearAmount = Number(BigInt(row.incomeYearAmount));
        const inReceiptIncome = Math.max(0, incomeYearAmount);
        const inReceiptCredit = Math.max(0, netAmount - inReceiptIncome);
        const shiftIn = row.periodMonth.startsWith(`${year}-`);
        const effectiveDate = row.periodMonth.endsWith("-01-01") ? row.periodMonth : `${row.periodMonth.slice(0, 4)}-12-31`;
        const pushShift = (code: string, lineKey: AnlageVLineKey, amount: number) => {
          if (amount === 0) return;
          push(row.propertyId, {
            bookingDate: row.receivedOn,
            effectiveDate,
            accountCode: code,
            lineKey,
            type: "income",
            amountCents: shiftIn ? amount : -amount,
            description: ENTRY_DESCRIPTION.payment,
            adjustment: shiftIn ? "turn_of_year_in" : "turn_of_year_out",
            entryId: row.entryId,
          });
        };
        if (inReceiptIncome > 0) {
          const code = incomeAccount(row.kind, row.usage);
          const mapped = ANLAGE_V_ACCOUNT_MAP[code];
          pushShift(code, mapped ? mapped.lineKey : "rent_other_rooms", inReceiptIncome);
        }
        if (inReceiptCredit > 0) {
          pushShift(POSTING_ACCOUNTS.tenantCredit, "unallocated_tenant_credit", inReceiptCredit);
        }
      }

      const properties: AnlageVPropertyReport[] = [...byProperty.entries()]
        .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
        .map(([propId, entries]) => {
          const grouped = new Map<AnlageVLineKey, { type: "income" | "expense"; accounts: Set<string>; amountCents: number; entryCount: number }>();
          for (const e of entries) {
            const g = grouped.get(e.lineKey) ?? { type: e.type, accounts: new Set<string>(), amountCents: 0, entryCount: 0 };
            g.accounts.add(e.accountCode);
            g.amountCents += e.amountCents;
            g.entryCount += 1;
            grouped.set(e.lineKey, g);
          }
          const lines: AnlageVLineSummary[] = [...grouped.entries()]
            .filter(([, g]) => g.amountCents !== 0)
            .sort(([a], [b]) => lineOrder(a) - lineOrder(b))
            .map(([lineKey, g]) => ({
              lineKey,
              type: g.type,
              accounts: [...g.accounts].sort(),
              amountCents: g.amountCents,
              entryCount: g.entryCount,
            }));
          const incomeCents = lines.filter((l) => l.type === "income").reduce((s, l) => s + l.amountCents, 0);
          const expenseCents = lines.filter((l) => l.type === "expense").reduce((s, l) => s + l.amountCents, 0);
          return {
            propertyId: propId,
            lines,
            entries: entries.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.bookingDate.localeCompare(b.bookingDate) || a.accountCode.localeCompare(b.accountCode)),
            incomeCents,
            expenseCents,
            resultCents: incomeCents - expenseCents,
          };
        })
        .filter((p) => p.lines.length > 0 || p.entries.length > 0);

      const totalIncomeCents = properties.reduce((s, p) => s + p.incomeCents, 0);
      const totalExpenseCents = properties.reduce((s, p) => s + p.expenseCents, 0);
      return {
        year,
        rules: { turnOfYearWindowDays: 10, tenantCreditMode: "receipt_year_unrefunded", reviewed: false },
        properties,
        totalIncomeCents,
        totalExpenseCents,
        totalResultCents: totalIncomeCents - totalExpenseCents,
      };
  }

  /** Renders the Anlage V report as CSV with property names resolved atomically in one transaction. */
  anlageVCsv(tenantId: string, year: number, propertyId?: string): Promise<string> {
    return this.db.run(tenantId, async (c) => {
      const report = await this.computeAnlageV(c, year, propertyId);
      const rows = (
        await c.query<{ id: string; name: string }>(
          "SELECT id, name FROM property WHERE ($1::uuid IS NULL OR id = $1)",
          [propertyId ?? null],
        )
      ).rows;
      return formatAnlageVCsv(report, new Map(rows.map((r) => [r.id, r.name])));
    });
  }

  /**
   * Separate reporting under § 35a (2) and (3) EStG for a calendar year:
   * - Labour cost lines recorded on non-reversed expenses paid in `year`, and
   * - Per-tenancy shares from non-cancelled finalized settlements ending in `year`.
   */
  section35a(tenantId: string, year: number, propertyId?: string): Promise<Section35aReport> {
    return this.db.run(tenantId, async (c) => {
      if (propertyId) found((await c.query("SELECT 1 FROM property WHERE id = $1", [propertyId])).rows[0]);
      const from = `${year}-01-01`;
      const to = `${year}-12-31`;

      const expenseRows = (
        await c.query<{
          propertyId: string;
          expenseId: string;
          paidOn: string;
          vendor: string | null;
          description: string | null;
          accountCode: string;
          operatingCostCategory: OperatingCostCategoryKey | null;
          amount: string;
          household: string;
          craftsman: string;
        }>(
          `SELECT l.property_id AS "propertyId", e.id AS "expenseId", e.paid_on::text AS "paidOn",
                  e.vendor, e.description, a.code AS "accountCode", l.operating_cost_category AS "operatingCostCategory",
                  l.amount_cents::text AS amount, l.section35a_household_cents::text AS household,
                  l.section35a_craftsman_cents::text AS craftsman
           FROM expense_line l
           JOIN expense e ON e.id = l.expense_id
           JOIN account a ON a.id = l.account_id
           WHERE e.reversal_entry_id IS NULL
             AND e.paid_on BETWEEN $1::date AND $2::date
             AND (l.section35a_household_cents > 0 OR l.section35a_craftsman_cents > 0)
             AND ($3::uuid IS NULL OR l.property_id = $3)
           ORDER BY l.property_id, e.paid_on, e.id, l.id`,
          [from, to, propertyId ?? null],
        )
      ).rows;

      const settlementRows = (
        await c.query<{
          id: string;
          propertyId: string;
          from: string;
          to: string;
          result: SettlementResult;
        }>(
          `SELECT s.id, s.property_id AS "propertyId", lower(s.period)::text AS from, (upper(s.period) - 1)::text AS to, s.result
           FROM settlement s
           WHERE s.cancelled_at IS NULL AND s.superseded_at IS NULL
             AND extract(year FROM (upper(s.period) - 1)) = $1
             AND ($2::uuid IS NULL OR s.property_id = $2)
           ORDER BY s.property_id, lower(s.period), s.id`,
          [year, propertyId ?? null],
        )
      ).rows;

      const map = new Map<string, { expenses: Section35aExpenseItem[]; tenancyShares: Section35aTenancyShare[] }>();
      const ensure = (id: string) => {
        const existing = map.get(id);
        if (existing) return existing;
        const created = { expenses: [] as Section35aExpenseItem[], tenancyShares: [] as Section35aTenancyShare[] };
        map.set(id, created);
        return created;
      };

      for (const row of expenseRows) {
        ensure(row.propertyId).expenses.push({
          expenseId: row.expenseId,
          paidOn: row.paidOn,
          vendor: row.vendor,
          description: row.description,
          accountCode: row.accountCode,
          operatingCostCategory: row.operatingCostCategory,
          amountCents: Number(BigInt(row.amount)),
          householdCents: Number(BigInt(row.household)),
          craftsmanCents: Number(BigInt(row.craftsman)),
        });
      }

      for (const s of settlementRows) {
        for (const st of s.result.statements) {
          const hh = st.section35a?.householdCents ?? 0;
          const cr = st.section35a?.craftsmanCents ?? 0;
          if (hh === 0 && cr === 0) continue;
          ensure(s.propertyId).tenancyShares.push({
            settlementId: s.id,
            from: s.from,
            to: s.to,
            tenancyId: st.tenancyId,
            householdCents: hh,
            craftsmanCents: cr,
          });
        }
      }

      return {
        year,
        properties: [...map.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([propId, data]) => ({
            propertyId: propId,
            totalHouseholdCents: data.expenses.reduce((sum, e) => sum + e.householdCents, 0),
            totalCraftsmanCents: data.expenses.reduce((sum, e) => sum + e.craftsmanCents, 0),
            expenses: data.expenses,
            tenancyShares: data.tenancyShares,
          })),
      };
    });
  }
}
