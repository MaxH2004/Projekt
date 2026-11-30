import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { BankAccount, BankImportResult, BankTransactionView } from "@hv/contracts";
import { CamtParseError, parseCamt053, type CamtStatement } from "@hv/integrations";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";

const ACCOUNT = `id, name, iban`;

export interface TransactionFilter {
  bankAccountId?: string;
  status?: "unassigned" | "assigned";
  from?: string;
  to?: string;
}

@Injectable()
export class BankingService {
  constructor(private readonly db: TenantDb) {}

  listAccounts(tenantId: string): Promise<BankAccount[]> {
    return this.db.run(tenantId, async (c) => (await c.query<BankAccount>(`SELECT ${ACCOUNT} FROM bank_account ORDER BY name, iban`)).rows);
  }

  /** An IBAN can be registered once per organization; a second time is a `conflict`. */
  createAccount(tenantId: string, input: { name: string; iban: string }): Promise<BankAccount> {
    return this.db.run(tenantId, async (c) =>
      (await c.query<BankAccount>(`INSERT INTO bank_account (tenant_id, name, iban) VALUES ($1, $2, $3) RETURNING ${ACCOUNT}`, [tenantId, input.name, input.iban]))
        .rows[0]!,
    );
  }

  /** Imports a CAMT.053 statement. Transactions imported before are skipped. */
  importStatement(tenantId: string, bankAccountId: string, content: string): Promise<BankImportResult> {
    return this.db.run(tenantId, async (c) => {
      const account = found((await c.query<{ iban: string }>("SELECT iban FROM bank_account WHERE id = $1", [bankAccountId])).rows[0]);
      let statement: CamtStatement;
      try {
        statement = parseCamt053(content);
      } catch (err) {
        if (err instanceof CamtParseError) throw new ApiError("invalid_bank_file");
        throw err;
      }
      if (statement.iban !== account.iban) throw new ApiError("bank_account_mismatch");

      // The file is kept as uploaded; the same file twice is stored once.
      const sha256 = createHash("sha256").update(content).digest("hex");
      await c.query(
        `INSERT INTO bank_statement_file (tenant_id, bank_account_id, format, sha256, content) VALUES ($1, $2, 'camt053', $3, $4)
         ON CONFLICT (bank_account_id, sha256) DO NOTHING`,
        [tenantId, bankAccountId, sha256, content],
      );
      const fileId = (await c.query<{ id: string }>("SELECT id FROM bank_statement_file WHERE bank_account_id = $1 AND sha256 = $2", [bankAccountId, sha256]))
        .rows[0]!.id;

      const txs = statement.transactions;
      const inserted = await c.query(
        `INSERT INTO bank_transaction
           (tenant_id, bank_account_id, statement_file_id, import_key, booking_date, value_date, amount_cents, counterparty_name, counterparty_iban, remittance_info)
         SELECT $1, $2, $10, t.key, t.booking_date, t.value_date, t.amount, t.name, t.iban, t.info
         FROM unnest($3::text[], $4::date[], $5::date[], $6::bigint[], $7::text[], $8::text[], $9::text[])
           AS t (key, booking_date, value_date, amount, name, iban, info)
         ON CONFLICT (bank_account_id, import_key) DO NOTHING`,
        [
          tenantId,
          bankAccountId,
          txs.map((t) => t.providerTransactionId),
          txs.map((t) => t.bookingDate),
          txs.map((t) => t.valueDate),
          txs.map((t) => t.amountCents.toString()),
          txs.map((t) => t.counterpartyName),
          txs.map((t) => t.counterpartyIban),
          txs.map((t) => t.remittanceInfo),
          fileId,
        ],
      );
      const imported = inserted.rowCount ?? 0;
      return { imported, skipped: txs.length - imported };
    });
  }

  /** Newest first. An unassigned transaction carries a suggestion from earlier assignments of the same IBAN. */
  listTransactions(tenantId: string, filter: TransactionFilter): Promise<BankTransactionView[]> {
    return this.db.run(tenantId, async (c) => {
      if (filter.bankAccountId) found((await c.query("SELECT 1 FROM bank_account WHERE id = $1", [filter.bankAccountId])).rows[0]);
      const rows = (
        await c.query<Omit<BankTransactionView, "amountCents"> & { amount: string }>(
          `SELECT t.id, t.bank_account_id AS "bankAccountId", t.booking_date::text AS "bookingDate", t.value_date::text AS "valueDate",
                  t.amount_cents::text AS amount, t.counterparty_name AS "counterpartyName", t.counterparty_iban AS "counterpartyIban",
                  t.remittance_info AS "remittanceInfo",
                  CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
                    'id', a.id, 'tenancyId', a.tenancy_id, 'accountCode', acc.code, 'propertyId', a.property_id, 'journalEntryId', a.journal_entry_id
                  ) END AS assignment,
                  CASE WHEN a.id IS NULL AND t.amount_cents > 0 THEN (
                    SELECT CASE WHEN count(DISTINCT p.tenancy_id) = 1 THEN (array_agg(p.tenancy_id))[1] END
                    FROM bank_transaction pt JOIN transaction_assignment p ON p.bank_transaction_id = pt.id AND p.reversed_at IS NULL
                    WHERE pt.counterparty_iban = t.counterparty_iban AND p.tenancy_id IS NOT NULL
                  ) END AS "suggestedTenancyId"
           FROM bank_transaction t
           LEFT JOIN transaction_assignment a ON a.bank_transaction_id = t.id AND a.reversed_at IS NULL
           LEFT JOIN account acc ON acc.id = a.account_id
           WHERE ($1::uuid IS NULL OR t.bank_account_id = $1)
             AND ($2::text IS NULL OR ($2 = 'assigned') = (a.id IS NOT NULL))
             AND ($3::date IS NULL OR t.booking_date >= $3)
             AND ($4::date IS NULL OR t.booking_date <= $4)
           ORDER BY t.booking_date DESC, t.created_at DESC, t.id`,
          [filter.bankAccountId ?? null, filter.status ?? null, filter.from ?? null, filter.to ?? null],
        )
      ).rows;
      return rows.map(({ amount, ...row }) => ({ ...row, amountCents: Number(amount) }));
    });
  }
}
