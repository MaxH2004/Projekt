import { SKR04_RENTAL_2026 } from "@hv/db";
import type { AnlageVReport, Section35aReport, Settlement } from "@hv/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANLAGE_V_ACCOUNT_MAP } from "./modules/tax/index.js";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

let api: TestApp;
let anna: string;
let ben: string;
let prop1: string;
let prop2: string;
let tenancy1: string;
let tenancy2: string;

const password = "a long enough password";
const call = async (cookie: string, method: string, path: string, body?: unknown) => {
  const res = await api.request(method, path, { cookie, body });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : undefined };
};
const ok = async <T = unknown>(cookie: string, method: string, path: string, body?: unknown): Promise<T> => {
  const res = await call(cookie, method, path, body);
  expect(res.status, `${method} ${path}: ${res.text}`).toBeLessThan(300);
  return res.body as T;
};

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));

  prop1 = (await ok<{ id: string }>(anna, "POST", "/properties", { name: "=Linden Street 5" })).id;
  prop2 = (await ok<{ id: string }>(anna, "POST", "/properties", { name: "Oak Road 2" })).id;
  const b1 = await ok<{ id: string }>(anna, "POST", `/properties/${prop1}/buildings`, { street: "Linden Street 5", postalCode: "12345", city: "Sampletown", state: "BY" });
  const u1 = await ok<{ id: string }>(anna, "POST", `/buildings/${b1.id}/units`, {
    label: "GF left",
    usage: "apartment",
    area: { areaCentiSqm: 4000, validFrom: "2020-01-01" },
  });
  const u2 = await ok<{ id: string }>(anna, "POST", `/buildings/${b1.id}/units`, {
    label: "GF right",
    usage: "garage",
    area: { areaCentiSqm: 6000, validFrom: "2020-01-01" },
  });
  const p1 = await ok<{ id: string }>(anna, "POST", "/persons", { kind: "natural", familyName: "Alpha" });
  const p2 = await ok<{ id: string }>(anna, "POST", "/persons", { kind: "natural", familyName: "Beta" });

  tenancy1 = (
    await ok<{ id: string }>(anna, "POST", "/tenancies", {
      unitId: u1.id,
      startDate: "2025-12-01",
      personIds: [p1.id],
      baseRentCents: 70000,
      operatingCostAdvanceCents: 15000,
    })
  ).id;
  tenancy2 = (
    await ok<{ id: string }>(anna, "POST", "/tenancies", {
      unitId: u2.id,
      startDate: "2025-12-01",
      personIds: [p2.id],
      baseRentCents: 10000,
    })
  ).id;
});

afterAll(() => api.close());

describe("SKR 04 to Anlage V mapping", () => {
  it("maps every income and expense account of SKR 04 with matching account type", () => {
    for (const acc of SKR04_RENTAL_2026) {
      if (acc.type !== "income" && acc.type !== "expense") continue;
      const mapped = ANLAGE_V_ACCOUNT_MAP[acc.code];
      expect(mapped, `missing Anlage V mapping for ${acc.code} (${acc.name})`).toBeDefined();
      expect(mapped!.type, acc.code).toBe(acc.type);
    }
  });
});

describe("Anlage V (§ 21 EStG) report and CSV export", () => {
  it("applies the ±10 day turn-of-year rule (T2) and unrefunded tenant credit rule (T4 Proposal C)", async () => {
    // Generate Dec 2025 and Jan 2026 charges first.
    await ok(anna, "POST", "/charges/generate", { month: "2025-12" });
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });

    const charges1 = await ok<{ id: string; month: string; kind: string; amountCents: number }[]>(anna, "GET", `/charges?tenancyId=${tenancy1}`);
    const dec25 = charges1.filter((c) => c.month === "2025-12");
    const jan26 = charges1.filter((c) => c.month === "2026-01");

    // 1. Jan 2026 rent (850.00) paid early on 2025-12-29 (within 10 days before Jan 1): must shift OUT of 2025 and INTO 2026.
    await ok(anna, "POST", "/payments", {
      tenancyId: tenancy1,
      receivedOn: "2025-12-29",
      amountCents: 85000,
      allocations: jan26.map((c) => ({ chargeId: c.id, amountCents: c.amountCents })),
    });

    // 2. Dec 2025 rent (850.00) paid late on 2026-01-05 (within 10 days after Dec 31): must shift OUT of 2026 and INTO 2025.
    await ok(anna, "POST", "/payments", {
      tenancyId: tenancy1,
      receivedOn: "2026-01-05",
      amountCents: 85000,
      allocations: dec25.map((c) => ({ chargeId: c.id, amountCents: c.amountCents })),
    });

    // 3. Garage tenancy2: Dec 2025 rent (100.00) paid on 2026-01-11 (OUTSIDE 10-day window) + 50.00 overpayment -> stays in 2026,
    //    with the 50.00 unallocated credit counted in 2026 (T4 Proposal C).
    const charges2 = await ok<{ id: string; month: string; amountCents: number }[]>(anna, "GET", `/charges?tenancyId=${tenancy2}`);
    const dec25Garage = charges2.find((c) => c.month === "2025-12")!;
    await ok(anna, "POST", "/payments", {
      tenancyId: tenancy2,
      receivedOn: "2026-01-11",
      amountCents: 15000,
      allocations: [{ chargeId: dec25Garage.id, amountCents: 10000 }],
    });

    // 4. Tenancy2 Jan 2027 rent paid on 2026-12-28 BEFORE 2027-01 charges exist (sits in credit 350000 at year end, applied 2027-01-01):
    //    First pay Jan 2026 charge normally so credit is clean.
    const jan26Garage = charges2.find((c) => c.month === "2026-01")!;
    await ok(anna, "POST", "/payments", {
      tenancyId: tenancy2,
      receivedOn: "2026-01-12",
      amountCents: 5000,
      allocations: [{ chargeId: jan26Garage.id, amountCents: 5000 }],
    });
    // Apply the 50.00 credit from 2026-01-11 to the remaining 50.00 of Jan 2026 in 2026: same year, nets to 0 on 350000!
    await ok(anna, "POST", `/tenancies/${tenancy2}/apply-credit`, { bookingDate: "2026-01-15" });

    // Now pay 2027-01 rent (100.00) on 2026-12-28 BEFORE 2027-01 charges exist.
    await ok(anna, "POST", "/payments", { tenancyId: tenancy2, receivedOn: "2026-12-28", amountCents: 10000 });
    // Generate 2027-01 charges (auto-applies the 100.00 credit on today's date — let's check using apply-credit? generateCharges uses todayInGermany;
    // instead let's test an explicit 2025 overpayment applied in 2026 via tenancy1!).
    // Overpayment of 200.00 on tenancy1 in 2025-12-15, NOT refunded in 2025, applied to 2026-02 in 2026-02-02:
    await ok(anna, "POST", "/payments", { tenancyId: tenancy1, receivedOn: "2025-12-15", amountCents: 20000, allocations: [] });
    await ok(anna, "POST", "/charges/generate", { month: "2026-02" });
    await ok(anna, "POST", `/tenancies/${tenancy1}/apply-credit`, { bookingDate: "2026-02-02" });

    // Expenses in 2026: maintenance (645000) 400.00, loan interest (730000) 250.00, garden (630300) 300.00 with § 35a labour.
    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-03-10",
      paidFrom: "bank",
      vendor: "Garden Co",
      description: "Spring gardening",
      lines: [
        { accountCode: "630300", propertyId: prop1, amountCents: 30000, operatingCostCategory: "garden", section35aHouseholdCents: 20000 },
        { accountCode: "645000", propertyId: prop1, amountCents: 40000, section35aCraftsmanCents: 25000 },
      ],
    });
    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-04-01",
      paidFrom: "bank",
      vendor: "Mortgage Bank",
      lines: [{ accountCode: "730000", propertyId: prop2, amountCents: 25000 }],
    });

    const report2025 = await ok<AnlageVReport>(anna, "GET", "/tax/anlage-v?year=2025");
    expect(report2025.rules).toEqual({ turnOfYearWindowDays: 10, tenantCreditMode: "receipt_year_unrefunded", reviewed: false });
    const p1_2025 = report2025.properties.find((p) => p.propertyId === prop1)!;
    // In 2025: Dec 2025 rent of tenancy1 (700 base + 150 advance = 850 shifted IN from 2026-01-05)
    //        + 200 unallocated tenant credit received 2025-12-15 (T4 Proposal C).
    //        Jan 2026 rent paid 2025-12-29 shifted OUT -> 0 in 2025.
    expect(p1_2025.lines.map((l) => [l.lineKey, l.amountCents])).toEqual([
      ["rent_apartments", 70000],
      ["operating_cost_advances", 15000],
      ["unallocated_tenant_credit", 20000],
    ]);
    expect(p1_2025.incomeCents).toBe(105000);

    const report2026 = await ok<AnlageVReport>(anna, "GET", "/tax/anlage-v?year=2026");
    const p1_2026 = report2026.properties.find((p) => p.propertyId === prop1)!;
    // In 2026 for prop1:
    //   - tenancy1 Jan 2026 (700 + 150 = 850, shifted IN from 2025-12-29)
    //   - tenancy1 Dec 2025 (850 received 2026-01-05 shifted OUT -> 0)
    //   - tenancy1 200 credit from 2025 applied in 2026-02 -> 410500 +200, 350000 -200 -> nets to 0 extra income!
    //   - tenancy2 Dec 2025 paid 2026-01-11 (outside window -> 100 garage in 2026) + 50 credit applied 2026-01-15 + 50 cash 2026-01-12 = 200 garage in 2026
    //   - tenancy2 100 unallocated paid 2026-12-28 (not yet applied to 2027-01) -> +100 unallocated_tenant_credit
    // Total 2026 prop1 income = 850 + 200 + 100 = 1150.00; expenses = 300 + 400 = 700.00; result = 450.00.
    expect(p1_2026.incomeCents).toBe(115000);
    expect(p1_2026.expenseCents).toBe(70000);
    expect(p1_2026.resultCents).toBe(45000);
    expect(p1_2026.lines.find((l) => l.lineKey === "maintenance")?.amountCents).toBe(40000);
    expect(p1_2026.lines.find((l) => l.lineKey === "allocated_operating_costs")?.amountCents).toBe(30000);

    const p2_2026 = report2026.properties.find((p) => p.propertyId === prop2)!;
    expect(p2_2026.lines.map((l) => [l.lineKey, l.amountCents])).toEqual([["loan_interest", 25000]]);
    expect(p2_2026.resultCents).toBe(-25000);

    // Filter by single property
    const filtered = await ok<AnlageVReport>(anna, "GET", `/tax/anlage-v?year=2026&propertyId=${prop2}`);
    expect(filtered.properties.map((p) => p.propertyId)).toEqual([prop2]);

    // CSV export includes UTF-8 BOM, summary + entry rows, and neutralizes formula prefix "=Linden Street 5"
    const csvRaw = await api.request("GET", "/tax/anlage-v/csv?year=2026", { cookie: anna });
    expect(csvRaw.status).toBe(200);
    expect(csvRaw.headers.get("content-type")).toContain("text/csv");
    const csvBytes = Buffer.from(await csvRaw.arrayBuffer());
    expect([...csvBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = csvBytes.subarray(3).toString("utf8");
    expect(csvText.startsWith("section;year;property;")).toBe(true);
    expect(csvText).toContain("'=Linden Street 5");
    expect(csvText).toContain("summary;2026;");
    expect(csvText).toContain("entry;2026;");

    // Tenant isolation
    expect((await ok<AnlageVReport>(ben, "GET", "/tax/anlage-v?year=2026")).properties).toEqual([]);
  });

  it("handles T2 turn-of-year charge cancellation in the following year without stranding or double-counting income", async () => {
    const p = (await ok<{ id: string }>(anna, "POST", "/properties", { name: "T2 Cancel St 9" })).id;
    const b = (await ok<{ id: string }>(anna, "POST", `/properties/${p}/buildings`, { street: "T2 Cancel St 9", postalCode: "12345", city: "City" })).id;
    const u = (await ok<{ id: string }>(anna, "POST", `/buildings/${b}/units`, { label: "1", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok<{ id: string }>(anna, "POST", "/persons", { kind: "natural", familyName: "Turn" })).id;
    const ten = (await ok<{ id: string }>(anna, "POST", "/tenancies", {
      unitId: u,
      startDate: "2027-12-01",
      personIds: [pers],
      baseRentCents: 50000,
      operatingCostAdvanceCents: 0,
    })).id;

    // Generate Jan 2028 charge (due 2028-01-05) and pay it on 2027-12-28 (within ±10d window).
    await ok(anna, "POST", "/charges/generate", { month: "2028-01" });
    await ok(anna, "POST", "/payments", { tenancyId: ten, receivedOn: "2027-12-28", amountCents: 50000 });

    // End the tenancy on 2027-12-31, which cancels the 2028-01 charge and releases the 50000 back to unallocated credit.
    await ok(anna, "POST", `/tenancies/${ten}/end`, { endDate: "2027-12-31" });

    // Cash was received in 2027 and never refunded -> 50000 unallocated_tenant_credit in 2027, 0 in 2028.
    const r2027 = await ok<AnlageVReport>(anna, "GET", `/tax/anlage-v?year=2027&propertyId=${p}`);
    const r2028 = await ok<AnlageVReport>(anna, "GET", `/tax/anlage-v?year=2028&propertyId=${p}`);
    expect(r2027.properties[0]?.incomeCents).toBe(50000);
    expect(r2028.properties[0]?.incomeCents ?? 0).toBe(0);
  });
});

describe("§ 35a EStG labour costs and settlement shares", () => {
  it("validates labour shares do not exceed line amount", async () => {
    const bad = await call(anna, "POST", "/expenses", {
      paidOn: "2026-05-01",
      paidFrom: "bank",
      lines: [{ accountCode: "630300", propertyId: prop1, amountCents: 10000, section35aHouseholdCents: 6000, section35aCraftsmanCents: 5000 }],
    });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ code: "validation_failed", fields: ["lines.0.section35aHouseholdCents"] });
  });

  it("splits § 35a labour costs in operating cost settlements and reports them under /tax/section-35a", async () => {
    // Add chimney sweep expense with craftsman labour on prop1 in 2026.
    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-05-15",
      paidFrom: "bank",
      vendor: "Sweep GmbH",
      lines: [
        { accountCode: "632200", propertyId: prop1, amountCents: 15000, operatingCostCategory: "chimney_cleaning", section35aCraftsmanCents: 10000 },
      ],
    });
    // Record and reverse an expense so we verify reversed expenses are excluded.
    const rev = await ok<{ id: string }>(anna, "POST", "/expenses", {
      paidOn: "2026-05-20",
      paidFrom: "bank",
      lines: [{ accountCode: "630300", propertyId: prop1, amountCents: 5000, section35aHouseholdCents: 5000 }],
    });
    await ok(anna, "POST", `/expenses/${rev.id}/reverse`, { bookingDate: "2026-05-21" });

    // Finalize 2026 settlement for prop1 by area: u1 = 40 m² (40%), u2 = 60 m² (60%).
    // Garden household labour = 200.00 -> u1 gets 80.00, u2 gets 120.00.
    // Chimney craftsman labour = 100.00 -> u1 gets 40.00, u2 gets 60.00.
    const settlement = await ok<Settlement>(anna, "POST", "/settlements", {
      propertyId: prop1,
      from: "2026-01-01",
      to: "2026-12-31",
      dueDate: "2027-02-01",
      keys: {
        garden: { key: "area" },
        chimney_cleaning: { key: "area" },
      },
    });
    const st1 = settlement.result.statements.find((s) => s.tenancyId === tenancy1)!;
    const st2 = settlement.result.statements.find((s) => s.tenancyId === tenancy2)!;
    expect(st1.section35a).toEqual({ householdCents: 8000, craftsmanCents: 4000 });
    expect(st2.section35a).toEqual({ householdCents: 12000, craftsmanCents: 6000 });

    const s35 = await ok<Section35aReport>(anna, "GET", "/tax/section-35a?year=2026");
    expect(s35.properties).toHaveLength(1);
    const p1Report = s35.properties[0]!;
    expect(p1Report.propertyId).toBe(prop1);
    // Garden household 200.00, maintenance craftsman 250.00 + chimney craftsman 100.00 = 350.00 (reversed 50.00 excluded).
    expect(p1Report.totalHouseholdCents).toBe(20000);
    expect(p1Report.totalCraftsmanCents).toBe(35000);
    expect(p1Report.expenses).toHaveLength(3);
    expect(p1Report.tenancyShares).toHaveLength(2);
    expect(p1Report.tenancyShares).toEqual(
      expect.arrayContaining([
        { settlementId: settlement.id, from: "2026-01-01", to: "2026-12-31", tenancyId: tenancy1, householdCents: 8000, craftsmanCents: 4000 },
        { settlementId: settlement.id, from: "2026-01-01", to: "2026-12-31", tenancyId: tenancy2, householdCents: 12000, craftsmanCents: 6000 },
      ]),
    );

    // Tenant isolation
    expect((await ok<Section35aReport>(ben, "GET", "/tax/section-35a?year=2026")).properties).toEqual([]);
  });
});
