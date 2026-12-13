import { Injectable } from "@nestjs/common";
import type { AuditEntry, DataExport, OrganizationDetails } from "@hv/contracts";
import { found, TenantDb } from "../../common/tenant-db.js";

/**
 * Tables of an organization's data, in an order in which they can be read
 * back (parents before children). Identity tables (users, sessions) are not
 * organization data; the audit log is exported separately if ever needed.
 */
export const EXPORT_TABLES = [
  "organization_details", "account", "owner", "property", "building", "unit", "unit_area", "person", "tenancy", "tenancy_party",
  "rent_component", "tenancy_occupants", "meter", "meter_reading", "journal_entry", "journal_line", "rent_charge",
  "bank_account", "bank_transaction", "payment", "payment_allocation", "expense", "expense_line", "settlement",
  "settlement_statement", "credit_refund", "bank_booking", "deposit_interest", "payment_reminder", "document",
] as const;

/** Explicit ORDER BY ensuring parents precede self-referencing children and composite PKs stay deterministic. */
const EXPORT_ORDER: Partial<Record<(typeof EXPORT_TABLES)[number], string>> = {
  meter: "replaced_on NULLS FIRST, created_at, id",
  journal_entry: "created_at, id",
  settlement: "created_at, id",
  tenancy_party: "tenancy_id, person_id",
  payment_allocation: "payment_id, charge_id, coalesce(journal_entry_id, '00000000-0000-0000-0000-000000000000')",
  settlement_statement: "settlement_id, tenancy_id",
};

export type OrganizationDetailsInput = Omit<{ [K in keyof OrganizationDetails]?: OrganizationDetails[K] | null }, "name">;

const SELECT = `SELECT o.name, d.street, d.postal_code AS "postalCode", d.city, d.account_holder AS "accountHolder", d.iban,
    o.auto_generate_charges AS "autoGenerateCharges"
  FROM organization o LEFT JOIN organization_details d ON d.tenant_id = o.id`;

@Injectable()
export class OrganizationService {
  constructor(private readonly db: TenantDb) {}

  details(tenantId: string): Promise<OrganizationDetails> {
    return this.db.run(tenantId, async (c) => found((await c.query<OrganizationDetails>(SELECT)).rows[0]));
  }

  /** Replaces all details; a field left out is cleared. */
  saveDetails(tenantId: string, input: OrganizationDetailsInput): Promise<OrganizationDetails> {
    return this.db.run(tenantId, async (c) => {
      await c.query(
        `INSERT INTO organization_details (tenant_id, street, postal_code, city, account_holder, iban)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id) DO UPDATE SET street = $2, postal_code = $3, city = $4, account_holder = $5, iban = $6, updated_at = now()`,
        [tenantId, input.street ?? null, input.postalCode ?? null, input.city ?? null, input.accountHolder ?? null, input.iban ?? null],
      );
      if (input.autoGenerateCharges !== undefined && input.autoGenerateCharges !== null) {
        await c.query("UPDATE organization SET auto_generate_charges = $2 WHERE id = $1", [tenantId, input.autoGenerateCharges]);
      }
      return found((await c.query<OrganizationDetails>(SELECT)).rows[0]);
    });
  }

  /** Newest changes first; `before` continues a page. */
  auditLog(tenantId: string, limit: number, before?: number): Promise<AuditEntry[]> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<Omit<AuditEntry, "id"> & { id: string }>(
          `SELECT audit_log.id::text AS id, at::text, user_id AS "userId", table_name AS "table", row_id AS "rowId", action,
                  old_row AS "oldRow", new_row AS "newRow"
           FROM audit_log WHERE ($1::bigint IS NULL OR audit_log.id < $1) ORDER BY audit_log.id DESC LIMIT $2`,
          [before ?? null, limit],
        )
      ).rows.map((r) => ({ ...r, id: Number(r.id) })),
    );
  }

  rename(tenantId: string, name: string): Promise<OrganizationDetails> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("UPDATE organization SET name = $2 WHERE id = $1 RETURNING id", [tenantId, name])).rows[0]);
      return found((await c.query<OrganizationDetails>(SELECT)).rows[0]);
    });
  }

  /**
   * All data of the organization, read in one atomic REPEATABLE READ READ ONLY
   * snapshot transaction so every exported table reflects the exact same point in time.
   */
  export(tenantId: string): Promise<DataExport> {
    return this.db.runReadOnlySnapshot(tenantId, async (c) => {
      const organization = found((await c.query<{ id: string; name: string }>("SELECT id, name FROM organization WHERE id = $1", [tenantId])).rows[0]);
      const tables: Record<string, Record<string, unknown>[]> = {};
      for (const table of EXPORT_TABLES) {
        // Row-level security limits every table to this organization. bytea comes as hex.
        const orderBy = EXPORT_ORDER[table] ?? "1";
        tables[table] = (await c.query(`SELECT * FROM ${table} ORDER BY ${orderBy}`)).rows.map((row: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString("hex") : v instanceof Date ? v.toISOString() : v])),
        );
      }
      return { format: "hv-export", version: 1, exportedAt: new Date().toISOString(), organization, tables };
    });
  }
}
