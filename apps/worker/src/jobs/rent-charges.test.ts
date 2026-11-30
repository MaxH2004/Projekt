import { migrate } from "@hv/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentMonth, runChargeGeneration } from "./rent-charges.js";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set");
if (!new URL(url).pathname.endsWith("_test")) throw new Error("Tests reset the schema and only run against databases whose name ends in _test");

const admin = new pg.Client({ connectionString: url });
const pool = new pg.Pool({ connectionString: url });

beforeAll(async () => {
  await admin.connect();
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(admin);
  // Two organizations, one with a tenancy at 800.00 base rent and 150.00 advance since 2026-01-01.
  const one = async (sql: string, params: unknown[] = []) => (await admin.query<{ id: string }>(sql, params)).rows[0]!.id;
  for (const name of ["A", "B"]) {
    const org = await one("INSERT INTO organization (name) VALUES ($1) RETURNING id", [name]);
    if (name === "B") continue;
    const property = await one("INSERT INTO property (tenant_id, name) VALUES ($1, 'P') RETURNING id", [org]);
    const building = await one("INSERT INTO building (tenant_id, property_id, street, postal_code, city) VALUES ($1, $2, 'S 1', '12345', 'T') RETURNING id", [org, property]);
    const unit = await one("INSERT INTO unit (tenant_id, building_id, label) VALUES ($1, $2, 'U') RETURNING id", [org, building]);
    const tenancy = await one("INSERT INTO tenancy (tenant_id, unit_id, term) VALUES ($1, $2, daterange('2026-01-01', NULL)) RETURNING id", [org, unit]);
    await admin.query(
      `INSERT INTO rent_component (tenant_id, tenancy_id, kind, amount_cents, valid) VALUES
       ($1, $2, 'base_rent', 80000, daterange('2026-01-01', NULL)), ($1, $2, 'operating_cost_advance', 15000, daterange('2026-01-01', NULL))`,
      [org, tenancy],
    );
  }
});

afterAll(async () => {
  await pool.end();
  await admin.end();
});

describe("rent charge job", () => {
  it("uses the month in Germany", () => {
    // 23:30 UTC on 31 January is already 1 February in Berlin (UTC+1).
    expect(currentMonth(new Date("2026-01-31T23:30:00Z"))).toBe("2026-02");
    expect(currentMonth(new Date("2026-01-31T22:30:00Z"))).toBe("2026-01");
  });

  it("creates the month's charges for every organization, once", async () => {
    const now = new Date("2026-03-10T08:00:00Z");
    expect(await runChargeGeneration(pool, now)).toEqual({ month: "2026-03", organizations: 2, created: 2, failed: [] });
    expect(await runChargeGeneration(pool, now)).toEqual({ month: "2026-03", organizations: 2, created: 0, failed: [] });
    const rows = (await admin.query("SELECT kind, amount_cents::int AS amount FROM rent_charge ORDER BY kind")).rows;
    expect(rows).toEqual([
      { kind: "base_rent", amount: 80_000 },
      { kind: "operating_cost_advance", amount: 15_000 },
    ]);
  });
});
