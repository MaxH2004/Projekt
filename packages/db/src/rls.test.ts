import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, withTenant } from "./index.js";
import { asAdmin, resetDatabase, testDatabaseUrl } from "./test-support.js";

const url = testDatabaseUrl();
const pool = new pg.Pool({ connectionString: url });
let tenantA: string;
let tenantB: string;
let unitA: string;

beforeAll(async () => {
  const seed = await resetDatabase(pool);
  expect(seed.applied).toEqual(["0001_init.sql", "0002_tenancy.sql", "0003_ledger.sql", "0004_identity.sql", "0005_metering.sql", "0006_receivables.sql", "0007_bank_import.sql", "0008_expenses.sql", "0009_settlements.sql", "0010_organization_details.sql", "0011_account_security.sql", "0012_audit_log.sql", "0013_documents.sql", "0014_credit_and_other_bookings.sql", "0015_tenancy_details.sql", "0016_organization_name.sql", "0017_rate_limit.sql", "0018_building_state.sql", "0019_unit_usage_and_proration.sql", "0020_charge_corrections.sql", "0021_rent_due_dates.sql", "0022_backup_reader.sql", "0023_tax_35a_labour_costs.sql", "0024_receipt_inbox.sql", "0025_job_queue.sql", "0026_master_data_extensions.sql", "0027_settlement_extensions.sql", "0028_audit_integrity_and_indexes.sql", "0029_oauth_quick_login.sql", "0030_payment_reminders.sql", "0031_org_auto_charges.sql", "0032_oauth_identity_update_grant.sql", "0033_audit_master_data.sql", "0034_email_verification_and_password_reset.sql"]);
  tenantA = seed.a.org;
  tenantB = seed.b.org;
  unitA = seed.a.unit;
});

afterAll(() => pool.end());

describe("migrations", () => {
  it("apply only once", async () => {
    expect(await asAdmin((admin) => migrate(admin))).toEqual([]);
  });

  it("store a checksum for every applied file", async () => {
    const rows = await asAdmin((admin) => admin.query("SELECT count(*)::int AS n FROM schema_migration WHERE checksum IS NULL OR checksum !~ '^[0-9a-f]{64}$'"));
    expect(rows.rows[0].n).toBe(0);
  });

  it("refuse to run when an applied file was changed", async () => {
    const original = (await asAdmin((admin) => admin.query("SELECT checksum FROM schema_migration WHERE name = '0001_init.sql'"))).rows[0].checksum;
    await asAdmin((admin) => admin.query("UPDATE schema_migration SET checksum = repeat('0', 64) WHERE name = '0001_init.sql'"));
    try {
      await expect(asAdmin((admin) => migrate(admin))).rejects.toThrow("0001_init.sql was changed");
    } finally {
      await asAdmin((admin) => admin.query("UPDATE schema_migration SET checksum = $1 WHERE name = '0001_init.sql'", [original]));
    }
  });

  it("refuse to run when an applied file is missing", async () => {
    await asAdmin((admin) => admin.query("INSERT INTO schema_migration (name, checksum) VALUES ('0000_gone.sql', repeat('0', 64))"));
    try {
      await expect(asAdmin((admin) => migrate(admin))).rejects.toThrow("0000_gone.sql was applied but its file is missing");
    } finally {
      await asAdmin((admin) => admin.query("DELETE FROM schema_migration WHERE name = '0000_gone.sql'"));
    }
  });

  it("fill in checksums recorded before they existed", async () => {
    await asAdmin((admin) => admin.query("UPDATE schema_migration SET checksum = NULL WHERE name = '0002_tenancy.sql'"));
    expect(await asAdmin((admin) => migrate(admin))).toEqual([]);
    const rows = await asAdmin((admin) => admin.query("SELECT checksum FROM schema_migration WHERE name = '0002_tenancy.sql'"));
    expect(rows.rows[0].checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("run one at a time", async () => {
    // Two runs at once: the advisory lock makes the second wait and then find nothing to do.
    const results = await Promise.all([asAdmin((admin) => migrate(admin)), asAdmin((admin) => migrate(admin))]);
    expect(results).toEqual([[], []]);
  });
});

describe("backup reader", () => {
  it("has a read policy on every table with row-level security", async () => {
    const missing = await asAdmin((admin) =>
      admin.query(
        `SELECT c.relname FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity
           AND NOT EXISTS (
             SELECT FROM pg_policy p
             WHERE p.polrelid = c.oid AND p.polcmd IN ('r', '*') AND p.polpermissive
               AND 'hv_dump'::regrole = ANY (p.polroles) AND pg_get_expr(p.polqual, p.polrelid) = 'true')
           OR (c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT has_table_privilege('hv_dump', c.oid, 'SELECT'))`,
      ),
    );
    expect(missing.rows).toEqual([]);
  });

  it("reads the rows of every tenant and cannot change them", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hv_dump");
      const names = (await client.query<{ name: string }>("SELECT name FROM property ORDER BY name")).rows.map((r) => r.name);
      expect(names).toEqual(["Property A", "Property B"]);
      await expect(client.query("UPDATE property SET name = 'changed'")).rejects.toThrow(/permission denied/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("tenant isolation", () => {
  it("shows each tenant only its own rows", async () => {
    for (const [tenant, name] of [[tenantA, "Property A"], [tenantB, "Property B"]] as const) {
      const rows = await withTenant(pool, tenant, (c) => c.query("SELECT name FROM property"));
      expect(rows.rows).toEqual([{ name }]);
      const orgs = await withTenant(pool, tenant, (c) => c.query("SELECT id FROM organization"));
      expect(orgs.rows).toEqual([{ id: tenant }]);
    }
  });

  it("is enabled and forced on every table", async () => {
    const unprotected = await asAdmin((admin) =>
      admin.query(
        `SELECT relname FROM pg_class
         WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> 'schema_migration'
           AND NOT (relrowsecurity AND relforcerowsecurity)`,
      ),
    );
    expect(unprotected.rows).toEqual([]);
  });

  it("shows nothing when no tenant is set", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hv_app");
      const tables = (await client.query<{ tablename: string }>(
        // Every table the application role may read at all.
        "SELECT relname AS tablename FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND has_table_privilege('hv_app', oid, 'SELECT')",
      )).rows.map((r) => r.tablename);
      expect(tables.length).toBeGreaterThanOrEqual(12);
      for (const table of tables) {
        expect((await client.query(`SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("does not carry the tenant into the next transaction on the same connection", async () => {
    const single = new pg.Pool({ connectionString: url, max: 1 });
    try {
      await withTenant(single, tenantA, (c) => c.query("SELECT 1"));
      const after = await single.query("SELECT current_tenant_id() AS t, current_user AS u");
      expect(after.rows[0].t).toBeNull();
      expect(after.rows[0].u).not.toBe("hv_app");
    } finally {
      await single.end();
    }
  });

  it("rejects writes for another tenant", async () => {
    await expect(
      withTenant(pool, tenantA, (c) => c.query("INSERT INTO property (tenant_id, name) VALUES ($1, 'foreign')", [tenantB])),
    ).rejects.toThrow(/row-level security/);
  });

  it("leaves other tenants' rows untouched on UPDATE and DELETE", async () => {
    const upd = await withTenant(pool, tenantA, (c) => c.query("UPDATE property SET name = 'hijacked' WHERE tenant_id = $1", [tenantB]));
    const del = await withTenant(pool, tenantA, (c) => c.query("DELETE FROM unit WHERE tenant_id = $1", [tenantB]));
    expect([upd.rowCount, del.rowCount]).toEqual([0, 0]);
    const check = await withTenant(pool, tenantB, (c) => c.query("SELECT name FROM property"));
    expect(check.rows).toEqual([{ name: "Property B" }]);
  });

  it("prevents references to rows of another tenant", async () => {
    const propertyA = (await withTenant(pool, tenantA, (c) => c.query<{ id: string }>("SELECT id FROM property"))).rows[0]!.id;
    await expect(
      withTenant(pool, tenantB, (c) =>
        c.query("INSERT INTO building (tenant_id, property_id, street, postal_code, city) VALUES ($1, $2, 'x', 'x', 'x')", [tenantB, propertyA])),
    ).rejects.toThrow(/foreign key/);
  });

  it("does not let the application role create organizations", async () => {
    await expect(
      withTenant(pool, tenantA, (c) => c.query("INSERT INTO organization (name) VALUES ('new')")),
    ).rejects.toThrow(/permission denied/);
  });

  it("runs readOnlySnapshot inside a repeatable-read read-only transaction isolated to one tenant", async () => {
    const result = await withTenant(
      pool,
      tenantA,
      async (c) => {
        const isolation = (await c.query<{ transaction_isolation: string }>("SHOW transaction_isolation")).rows[0]!.transaction_isolation;
        const readOnly = (await c.query<{ transaction_read_only: string }>("SHOW transaction_read_only")).rows[0]!.transaction_read_only;
        const names = (await c.query<{ name: string }>("SELECT name FROM property")).rows.map((r) => r.name);
        return { isolation, readOnly, names };
      },
      undefined,
      { readOnlySnapshot: true },
    );
    expect(result).toEqual({ isolation: "repeatable read", readOnly: "on", names: ["Property A"] });

    await expect(
      withTenant(
        pool,
        tenantA,
        (c) => c.query("INSERT INTO property (tenant_id, name) VALUES ($1, 'Blocked')", [tenantA]),
        undefined,
        { readOnlySnapshot: true },
      ),
    ).rejects.toThrow(/read-only transaction/);
  });
});

describe("time-versioned area", () => {
  const insert = (range: string, area: number) =>
    withTenant(pool, tenantA, (c) =>
      c.query("INSERT INTO unit_area (tenant_id, unit_id, area_centi_sqm, valid) VALUES ($1, $2, $3, $4)", [tenantA, unitA, area, range]));

  it("allows adjacent periods", async () => {
    await insert("[2020-01-01,2025-07-01)", 5437);
    await insert("[2025-07-01,)", 5612);
    const at = (day: string) =>
      withTenant(pool, tenantA, (c) => c.query("SELECT area_centi_sqm FROM unit_area WHERE unit_id = $1 AND valid @> $2::date", [unitA, day]));
    expect((await at("2025-06-30")).rows).toEqual([{ area_centi_sqm: 5437 }]);
    expect((await at("2025-07-01")).rows).toEqual([{ area_centi_sqm: 5612 }]);
  });

  it("rejects overlapping periods", async () => {
    await expect(insert("[2025-06-01,2025-08-01)", 6000)).rejects.toThrow(/exclusion constraint/);
  });
});
