import { cleanUpIdentity } from "@hv/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

let api: TestApp;
const password = "a long enough password";
const code = async (res: Response) => ((await res.json()) as { code: string }).code;

beforeAll(async () => {
  // A low limit so the test can reach it.
  api = await createTestApp({ AUTH_RATE_LIMIT: "4" });
});

afterAll(() => api.close());

describe("rate limit on authentication routes", () => {
  const wrongLogin = (headers?: Record<string, string>) =>
    api.request("POST", "/auth/login", { body: { email: "nobody@example.com", password: "wrong password 123" }, headers });

  it("refuses requests from one address above the limit", async () => {
    for (let i = 0; i < 4; i++) expect((await wrongLogin()).status).toBe(401);
    const blocked = await wrongLogin();
    expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
    // Registration counts against the same limit.
    expect(await code(await api.request("POST", "/auth/register", { body: { email: "x@example.com", password, organizationName: "X" } }))).toBe("rate_limited");
  });

  it("tells clients apart by the address the trusted proxy reports", async () => {
    // The test client connects from loopback, which is trusted by default, so X-Forwarded-For counts.
    expect((await wrongLogin({ "x-forwarded-for": "203.0.113.7" })).status).toBe(401);
    const rows = await api.sql<{ ip: string }>("SELECT DISTINCT ip FROM auth_attempt ORDER BY ip");
    expect(rows.map((r) => r.ip)).toContain("203.0.113.7");
  });
});

describe("headers", () => {
  it("sends security headers and no framework banner", async () => {
    const res = await api.request("GET", "/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-powered-by")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("audit log", () => {
  let cookie: string;
  let other: string;

  beforeAll(async () => {
    const ip = { "x-forwarded-for": "198.51.100.1" };
    cookie = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "audit@example.com", password, organizationName: "A" }, headers: ip }));
    other = sessionCookie(
      await api.request("POST", "/auth/register", { body: { email: "other@example.com", password, organizationName: "B" }, headers: { "x-forwarded-for": "198.51.100.2" } }),
    );
  });

  it("records who changed financial data", async () => {
    const post = async (path: string, body: unknown) => (await (await api.request("POST", path, { cookie, body })).json()) as { id: string };
    const property = await post("/properties", { name: "P" });
    const building = await post(`/properties/${property.id}/buildings`, { street: "S 1", postalCode: "12345", city: "T" });
    const unit = await post(`/buildings/${building.id}/units`, { label: "U" });
    const person = await post("/persons", { kind: "natural", familyName: "M" });
    const tenancy = await post("/tenancies", { unitId: unit.id, startDate: "2026-01-01", personIds: [person.id], baseRentCents: 80_000 });

    const me = (await (await api.request("GET", "/auth/me", { cookie })).json()) as { userId: string };
    const log = (await (await api.request("GET", "/audit-log?limit=500", { cookie })).json()) as {
      userId: string | null;
      tableName: string;
      operation: string;
      rowId: string;
      data: Record<string, unknown>;
    }[];
    const ofTenancy = log.filter((e) => e.tableName === "tenancy");
    expect(ofTenancy).toEqual([expect.objectContaining({ userId: me.userId, operation: "INSERT", rowId: tenancy.id })]);
    expect(log.find((e) => e.tableName === "rent_component")).toMatchObject({ userId: me.userId, data: expect.objectContaining({ amount_cents: 80000 }) });
    // The chart of accounts was created at registration, before anyone was logged in: the system.
    expect(log.filter((e) => e.tableName === "account").every((e) => e.userId === null)).toBe(true);

    const othersLog = (await (await api.request("GET", "/audit-log", { cookie: other })).json()) as { tableName: string }[];
    expect(othersLog.some((e) => e.tableName === "tenancy")).toBe(false);
    expect((await api.request("GET", "/audit-log?limit=0", { cookie })).status).toBe(400);
  });

  it("cannot be changed", async () => {
    await expect(api.sql("UPDATE audit_log SET operation = 'DELETE'")).rejects.toThrow(/immutable/);
    await expect(api.sql("DELETE FROM audit_log")).rejects.toThrow(/immutable/);
  });
});

describe("clean-up", () => {
  it("deletes expired sessions and old rate-limit records", async () => {
    await api.sql("UPDATE session SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM app_user WHERE email = 'other@example.com')");
    await api.sql("INSERT INTO auth_attempt (ip, at) VALUES ('192.0.2.1', now() - interval '2 days')");
    const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
      const result = await cleanUpIdentity(pool);
      expect(result.sessions).toBe(1);
      expect(result.attempts).toBe(1);
    } finally {
      await pool.end();
    }
  });
});
