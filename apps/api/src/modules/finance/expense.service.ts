import { Injectable } from "@nestjs/common";
import type { Account, DepreciationEntry, DepreciationInput, Expense, IncomeStatement, LoanRepaymentEntry, LoanRepaymentInput, OperatingCostCategoryKey } from "@hv/contracts";
import { postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@hv/db";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";
import { ENTRY_DESCRIPTION, NON_CASH_EXPENSE_ACCOUNTS, POSTING_ACCOUNTS } from "./posting-rules.js";

export interface ExpenseInput {
  paidOn: string;
  paidFrom: "bank" | "private";
  vendor?: string | null;
  description?: string | null;
  lines: {
    accountCode: string;
    propertyId: string;
    amountCents: number;
    operatingCostCategory?: OperatingCostCategoryKey | null;
    section35aHouseholdCents?: number;
    section35aCraftsmanCents?: number;
    servicePeriodFrom?: string | null;
    servicePeriodTo?: string | null;
  }[];
  /** Set when the expense books an imported outgoing bank transaction. */
  bankTransactionId?: string;
}

export interface ExpenseFilter {
  propertyId?: string;
  from?: string;
  to?: string;
}

@Injectable()
export class ExpenseService {
  constructor(private readonly db: TenantDb) {}

  listAccounts(tenantId: string): Promise<Account[]> {
    return this.db.run(tenantId, async (c) =>
      (await c.query<Omit<Account, "forExpenses">>("SELECT code, name, type FROM account ORDER BY code")).rows.map((a) => ({
        ...a,
        forExpenses: a.type === "expense" && !NON_CASH_EXPENSE_ACCOUNTS.includes(a.code),
      })),
    );
  }

  /** Records the expense and books its lines against bank or private contributions. */
  recordExpense(tenantId: string, input: ExpenseInput): Promise<Expense> {
    return this.db.run(tenantId, async (c) => {
      const codes = [...new Set(input.lines.map((l) => l.accountCode))];
      const accounts = new Map(
        (
          await c.query<{ code: string; id: string }>(
            "SELECT code, id FROM account WHERE code = ANY($1::text[]) AND type = 'expense' AND NOT (code = ANY($2::text[]))",
            [codes, NON_CASH_EXPENSE_ACCOUNTS],
          )
        ).rows.map((a) => [a.code, a.id]),
      );
      input.lines.forEach((line, i) => {
        if (!accounts.has(line.accountCode)) throw new ApiError("validation_failed", [`lines.${i}.accountCode`]);
      });
      const properties = new Set(
        (await c.query<{ id: string }>("SELECT id FROM property WHERE id = ANY($1::uuid[])", [[...new Set(input.lines.map((l) => l.propertyId))]])).rows.map((p) => p.id),
      );
      input.lines.forEach((line, i) => {
        if (!properties.has(line.propertyId)) throw new ApiError("not_found", [`lines.${i}.propertyId`]);
      });

      const total = input.lines.reduce((sum, l) => sum + BigInt(l.amountCents), 0n);
      const counterCode = input.paidFrom === "bank" ? POSTING_ACCOUNTS.bank : POSTING_ACCOUNTS.privateContribution;
      const counterId = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [counterCode])).rows[0]).id;
      const lines: JournalLineInput[] = [
        ...input.lines.map((l) => ({ accountId: accounts.get(l.accountCode)!, amountCents: BigInt(l.amountCents), propertyId: l.propertyId })),
        { accountId: counterId, amountCents: -total },
      ];
      const entryId = await postJournalEntry(c, tenantId, { bookingDate: input.paidOn, description: ENTRY_DESCRIPTION.expense, lines });

      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO expense (tenant_id, paid_on, amount_cents, paid_from, vendor, description, bank_transaction_id, journal_entry_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [tenantId, input.paidOn, total.toString(), input.paidFrom, input.vendor ?? null, input.description ?? null, input.bankTransactionId ?? null, entryId],
        )
      ).rows[0]!.id;
      for (const l of input.lines) {
        await c.query(
          `INSERT INTO expense_line (tenant_id, expense_id, account_id, property_id, amount_cents, operating_cost_category, section35a_household_cents, section35a_craftsman_cents, service_period)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::date IS NOT NULL THEN daterange($9::date, $10::date, '[]') ELSE NULL END)`,
          [
            tenantId,
            id,
            accounts.get(l.accountCode),
            l.propertyId,
            l.amountCents,
            l.operatingCostCategory ?? null,
            l.section35aHouseholdCents ?? 0,
            l.section35aCraftsmanCents ?? 0,
            l.servicePeriodFrom ?? null,
            l.servicePeriodTo ?? null,
          ],
        );
      }
      await c.query("SET CONSTRAINTS expense_consistent IMMEDIATE");
      return found((await this.read(c, "e.id = $1", [id]))[0]);
    });
  }

  reverseExpense(tenantId: string, id: string, bookingDate: string): Promise<Expense> {
    return this.db.run(tenantId, async (c) => {
      const expense = found(
        (
          await c.query<{ entryId: string; paidOn: string; reversed: boolean }>(
            `SELECT journal_entry_id AS "entryId", paid_on::text AS "paidOn", reversal_entry_id IS NOT NULL AS reversed FROM expense WHERE id = $1 FOR UPDATE`,
            [id],
          )
        ).rows[0],
      );
      if (expense.reversed) throw new ApiError("conflict");
      if (bookingDate < expense.paidOn) throw new ApiError("validation_failed", ["bookingDate"]);
      const reversalId = await reverseJournalEntry(c, tenantId, expense.entryId, { bookingDate, description: ENTRY_DESCRIPTION.expenseReversal });
      await c.query("UPDATE expense SET reversal_entry_id = $2 WHERE id = $1", [id, reversalId]);
      return found((await this.read(c, "e.id = $1", [id]))[0]);
    });
  }

  /** Expenses paid in the period; with a property, those with at least one line for it. */
  listExpenses(tenantId: string, filter: ExpenseFilter): Promise<Expense[]> {
    return this.db.run(tenantId, (c) =>
      this.read(
        c,
        `($1::uuid IS NULL OR EXISTS (SELECT FROM expense_line l WHERE l.expense_id = e.id AND l.property_id = $1))
         AND ($2::date IS NULL OR e.paid_on >= $2) AND ($3::date IS NULL OR e.paid_on <= $3)`,
        [filter.propertyId ?? null, filter.from ?? null, filter.to ?? null],
      ),
    );
  }

  /**
   * Income and expenses per property from the ledger, by booking date.
   * Income is shown positive. Reversals cancel out what they reverse.
   */
  incomeStatement(tenantId: string, from: string, to: string): Promise<IncomeStatement> {
    return this.db.run(tenantId, async (c) => {
      const rows = (
        await c.query<{ propertyId: string | null; code: string; type: "income" | "expense"; amount: string }>(
          `SELECT l.property_id AS "propertyId", a.code, a.type, sum(l.amount_cents)::text AS amount
           FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN account a ON a.id = l.account_id
           WHERE e.booking_date BETWEEN $1 AND $2 AND a.type IN ('income', 'expense')
           GROUP BY l.property_id, a.code, a.type
           HAVING sum(l.amount_cents) <> 0
           ORDER BY l.property_id NULLS LAST, a.code`,
          [from, to],
        )
      ).rows;
      const byProperty = new Map<string | null, typeof rows>();
      for (const row of rows) byProperty.set(row.propertyId, [...(byProperty.get(row.propertyId) ?? []), row]);
      return {
        from,
        to,
        properties: [...byProperty].map(([propertyId, accounts]) => {
          const shown = accounts.map((a) => ({ code: a.code, type: a.type, amountCents: Number(a.type === "income" ? -BigInt(a.amount) : BigInt(a.amount)) }));
          const incomeCents = shown.filter((a) => a.type === "income").reduce((s, a) => s + a.amountCents, 0);
          const expenseCents = shown.filter((a) => a.type === "expense").reduce((s, a) => s + a.amountCents, 0);
          return { propertyId, accounts: shown, incomeCents, expenseCents, resultCents: incomeCents - expenseCents };
        }),
      };
    });
  }

  private async read(c: pg.PoolClient, where: string, params: unknown[]): Promise<Expense[]> {
    const rows = (
      await c.query<
        Omit<Expense, "amountCents" | "lines"> & {
          amountCents: string;
          lines: (Omit<Expense["lines"][number], "amountCents" | "section35aHouseholdCents" | "section35aCraftsmanCents" | "servicePeriodFrom" | "servicePeriodTo"> & {
            amountCents: string;
            section35aHouseholdCents: string;
            section35aCraftsmanCents: string;
            servicePeriodFrom: string | null;
            servicePeriodTo: string | null;
          })[];
        }
      >(
        `SELECT e.id, e.paid_on::text AS "paidOn", e.amount_cents::text AS "amountCents", e.paid_from AS "paidFrom", e.vendor, e.description,
                e.bank_transaction_id AS "bankTransactionId", e.reversal_entry_id IS NOT NULL AS reversed,
                (SELECT jsonb_agg(jsonb_build_object('accountCode', a.code, 'propertyId', l.property_id, 'amountCents', l.amount_cents::text,
                                                     'operatingCostCategory', l.operating_cost_category,
                                                     'section35aHouseholdCents', l.section35a_household_cents::text,
                                                     'section35aCraftsmanCents', l.section35a_craftsman_cents::text,
                                                     'servicePeriodFrom', lower(l.service_period)::text,
                                                     'servicePeriodTo', (upper(l.service_period) - 1)::text) ORDER BY a.code, l.amount_cents, l.id)
                 FROM expense_line l JOIN account a ON a.id = l.account_id WHERE l.expense_id = e.id) AS lines
         FROM expense e WHERE ${where} ORDER BY e.paid_on, e.created_at, e.id`,
        params,
      )
    ).rows;
    return rows.map((row) => ({
      ...row,
      amountCents: Number(row.amountCents),
      lines: row.lines.map((l) => ({
        accountCode: l.accountCode,
        propertyId: l.propertyId,
        amountCents: Number(l.amountCents),
        operatingCostCategory: l.operatingCostCategory,
        section35aHouseholdCents: Number(l.section35aHouseholdCents),
        section35aCraftsmanCents: Number(l.section35aCraftsmanCents),
        ...(l.servicePeriodFrom && l.servicePeriodTo ? { servicePeriodFrom: l.servicePeriodFrom, servicePeriodTo: l.servicePeriodTo } : {}),
      })),
    }));
  }

  /** Lists non-cash building depreciation entries (AfA, account 622100). */
  listDepreciation(tenantId: string, filter?: { from?: string; to?: string }): Promise<DepreciationEntry[]> {
    return this.db.run(tenantId, async (c) => {
      const rows = (
        await c.query<{ id: string; propertyId: string; bookingDate: string; amountCents: string; reversed: boolean }>(
          `SELECT e.id, l.property_id AS "propertyId", e.booking_date::text AS "bookingDate", l.amount_cents::text AS "amountCents",
                  EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id) AS reversed
           FROM journal_entry e
           JOIN journal_line l ON l.entry_id = e.id
           JOIN account a ON a.id = l.account_id
           WHERE e.description = $1 AND a.code = $2 AND l.property_id IS NOT NULL
             AND ($3::date IS NULL OR e.booking_date >= $3::date)
             AND ($4::date IS NULL OR e.booking_date <= $4::date)
           ORDER BY e.booking_date DESC, e.created_at DESC`,
          [ENTRY_DESCRIPTION.depreciation, POSTING_ACCOUNTS.depreciation, filter?.from ?? null, filter?.to ?? null],
        )
      ).rows;
      return rows.map((r) => ({ ...r, amountCents: Number(r.amountCents) }));
    });
  }

  /** Books non-cash building depreciation (AfA): Debit 622100 (property), Credit 218000 (equity offset). */
  recordDepreciation(tenantId: string, input: DepreciationInput): Promise<DepreciationEntry> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM property WHERE id = $1", [input.propertyId])).rows[0]);
      const depAccount = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [POSTING_ACCOUNTS.depreciation])).rows[0]).id;
      const offsetAccount = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [POSTING_ACCOUNTS.privateContribution])).rows[0]).id;
      const amount = BigInt(input.amountCents);
      const id = await postJournalEntry(c, tenantId, {
        bookingDate: input.bookingDate,
        description: ENTRY_DESCRIPTION.depreciation,
        lines: [
          { accountId: depAccount, amountCents: amount, propertyId: input.propertyId },
          { accountId: offsetAccount, amountCents: -amount },
        ],
      });
      return { id, propertyId: input.propertyId, bookingDate: input.bookingDate, amountCents: input.amountCents, reversed: false };
    });
  }

  /** Reverses a depreciation journal entry. */
  reverseDepreciation(tenantId: string, id: string, bookingDate: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      const entry = found(
        (
          await c.query<{ bookingDate: string; reversed: boolean }>(
            `SELECT booking_date::text AS "bookingDate",
                    EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id) AS reversed
             FROM journal_entry e WHERE e.id = $1 AND e.description = $2 FOR UPDATE`,
            [id, ENTRY_DESCRIPTION.depreciation],
          )
        ).rows[0],
      );
      if (entry.reversed) throw new ApiError("conflict");
      if (bookingDate < entry.bookingDate) throw new ApiError("validation_failed", ["bookingDate"]);
      await reverseJournalEntry(c, tenantId, id, { bookingDate, description: ENTRY_DESCRIPTION.depreciationReversal });
    });
  }

  /** Lists loan repayment entries split into deductible interest (730000) and non-deductible principal (350000). */
  listLoanRepayments(tenantId: string, filter?: { from?: string; to?: string }): Promise<LoanRepaymentEntry[]> {
    return this.db.run(tenantId, async (c) => {
      const rows = (
        await c.query<{
          id: string;
          propertyId: string;
          paidOn: string;
          paidFrom: "bank" | "private";
          interestCents: string;
          principalCents: string;
          reversed: boolean;
        }>(
          `SELECT e.id,
                  min(l.property_id::text) FILTER (WHERE l.property_id IS NOT NULL) AS "propertyId",
                  e.booking_date::text AS "paidOn",
                  CASE WHEN bool_or(a.code = $2) THEN 'bank' ELSE 'private' END AS "paidFrom",
                  coalesce(sum(l.amount_cents) FILTER (WHERE a.code = $3), 0)::text AS "interestCents",
                  coalesce(sum(l.amount_cents) FILTER (WHERE a.code = $4), 0)::text AS "principalCents",
                  EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id) AS reversed
           FROM journal_entry e
           JOIN journal_line l ON l.entry_id = e.id
           JOIN account a ON a.id = l.account_id
           WHERE e.description = $1
             AND ($5::date IS NULL OR e.booking_date >= $5::date)
             AND ($6::date IS NULL OR e.booking_date <= $6::date)
           GROUP BY e.id, e.booking_date, e.created_at
           ORDER BY e.booking_date DESC, e.created_at DESC`,
          [
            ENTRY_DESCRIPTION.loanRepayment,
            POSTING_ACCOUNTS.bank,
            POSTING_ACCOUNTS.loanInterest,
            POSTING_ACCOUNTS.loanPrincipal,
            filter?.from ?? null,
            filter?.to ?? null,
          ],
        )
      ).rows;
      return rows
        .filter((r) => r.propertyId !== null)
        .map((r) => {
          const interestCents = Number(r.interestCents);
          const principalCents = Number(r.principalCents);
          return {
            id: r.id,
            propertyId: r.propertyId,
            paidOn: r.paidOn,
            paidFrom: r.paidFrom,
            interestCents,
            principalCents,
            totalCents: interestCents + principalCents,
            reversed: r.reversed,
          };
        });
    });
  }

  /** Books a loan repayment split into deductible interest (730000) and non-deductible principal (350000). */
  recordLoanRepayment(tenantId: string, input: LoanRepaymentInput): Promise<LoanRepaymentEntry> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM property WHERE id = $1", [input.propertyId])).rows[0]);
      const interestAccount = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [POSTING_ACCOUNTS.loanInterest])).rows[0]).id;
      const principalAccount = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [POSTING_ACCOUNTS.loanPrincipal])).rows[0]).id;
      const counterCode = input.paidFrom === "bank" ? POSTING_ACCOUNTS.bank : POSTING_ACCOUNTS.privateContribution;
      const counterAccount = found((await c.query<{ id: string }>("SELECT id FROM account WHERE code = $1", [counterCode])).rows[0]).id;

      const interest = BigInt(input.interestCents);
      const principal = BigInt(input.principalCents);
      const total = interest + principal;
      const lines: JournalLineInput[] = [
        ...(interest > 0n ? [{ accountId: interestAccount, amountCents: interest, propertyId: input.propertyId }] : []),
        ...(principal > 0n ? [{ accountId: principalAccount, amountCents: principal, propertyId: input.propertyId }] : []),
        { accountId: counterAccount, amountCents: -total },
      ];
      const id = await postJournalEntry(c, tenantId, { bookingDate: input.paidOn, description: ENTRY_DESCRIPTION.loanRepayment, lines });
      return {
        id,
        propertyId: input.propertyId,
        paidOn: input.paidOn,
        paidFrom: input.paidFrom,
        interestCents: input.interestCents,
        principalCents: input.principalCents,
        totalCents: input.interestCents + input.principalCents,
        reversed: false,
      };
    });
  }

  /** Reverses a loan repayment journal entry and re-opens any linked bank transaction booking. */
  reverseLoanRepayment(tenantId: string, id: string, bookingDate: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      const entry = found(
        (
          await c.query<{ bookingDate: string; reversed: boolean }>(
            `SELECT booking_date::text AS "bookingDate",
                    EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_entry_id = e.id) AS reversed
             FROM journal_entry e WHERE e.id = $1 AND e.description = $2 FOR UPDATE`,
            [id, ENTRY_DESCRIPTION.loanRepayment],
          )
        ).rows[0],
      );
      if (entry.reversed) throw new ApiError("conflict");
      if (bookingDate < entry.bookingDate) throw new ApiError("validation_failed", ["bookingDate"]);
      const reversalId = await reverseJournalEntry(c, tenantId, id, { bookingDate, description: ENTRY_DESCRIPTION.loanRepaymentReversal });
      await c.query("UPDATE bank_booking SET reversal_entry_id = $2 WHERE journal_entry_id = $1 AND reversal_entry_id IS NULL", [id, reversalId]);
    });
  }
}
