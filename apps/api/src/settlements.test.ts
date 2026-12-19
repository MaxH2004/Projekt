import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

// The case of apps/api/src/modules/settlement/assemble.test.ts, built through
// the API: costs from expenses, advances from paid charges.

let api: TestApp;
let anna: string;
let ben: string;
let property: string;
let unitA: string;
let unitB: string;
let t1: string;
let t2: string;

const password = "a long enough password";
const call = async (cookie: string, method: string, path: string, body?: unknown) => {
  const res = await api.request(method, path, { cookie, body });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
};
const ok = async (cookie: string, method: string, path: string, body?: unknown) => {
  const res = await call(cookie, method, path, body);
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
};
const expense = (paidOn: string, accountCode: string, amountCents: number, operatingCostCategory: string | null) =>
  ok(anna, "POST", "/expenses", { paidOn, paidFrom: "bank", lines: [{ accountCode, propertyId: property, amountCents, operatingCostCategory }] });

const period = { from: "2026-01-01", to: "2026-12-31" };
const keys = { insurance: { key: "area" }, street_cleaning_waste: { key: "units" }, water_supply: { key: "persons" } };

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));

  property = (await ok(anna, "POST", "/properties", { name: "Linden Street 5" })).id;
  const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 5", postalCode: "12345", city: "Sampletown" });
  unitA = (await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "A", area: { areaCentiSqm: 6000, validFrom: "2020-01-01" } })).id;
  unitB = (await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "B", area: { areaCentiSqm: 4000, validFrom: "2020-01-01" } })).id;
  const p1 = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "One" });
  const p2 = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Two" });
  // T1: 500.00 rent + 100.00 advance all year; T2 from 1 July: 400.00 + 50.00.
  t1 = (await ok(anna, "POST", "/tenancies", { unitId: unitA, startDate: "2025-01-01", personIds: [p1.id], baseRentCents: 50000, operatingCostAdvanceCents: 10000 })).id;
  t2 = (await ok(anna, "POST", "/tenancies", { unitId: unitB, startDate: "2026-07-01", personIds: [p2.id], baseRentCents: 40000, operatingCostAdvanceCents: 5000 })).id;
  for (let m = 1; m <= 12; m++) await ok(anna, "POST", "/charges/generate", { month: `2026-${String(m).padStart(2, "0")}` });
  // Everything paid: advances covered 12 × 100.00 = 1200.00 and 6 × 50.00 = 300.00.
  await ok(anna, "POST", "/payments", { tenancyId: t1, receivedOn: "2026-12-31", amountCents: 720000 });
  await ok(anna, "POST", "/payments", { tenancyId: t2, receivedOn: "2026-12-31", amountCents: 270000 });

  await expense("2026-03-01", "640000", 100000, "insurance");
  await expense("2026-04-01", "685900", 36500, "street_cleaning_waste");
  await expense("2026-05-01", "632800", 50000, "water_supply");
  await expense("2026-11-01", "632800", 23000, "water_supply");
  // Left out: heating, a cost paid in the previous year, one without category, a reversed one.
  await expense("2026-06-01", "632000", 50000, "heating");
  await expense("2025-12-31", "640000", 99900, "insurance");
  await expense("2026-06-01", "645000", 12300, null);
  const reversed = await expense("2026-06-01", "640000", 77700, "insurance");
  await ok(anna, "POST", `/expenses/${reversed.id}/reverse`, { bookingDate: "2026-06-02" });
});

afterAll(() => api.close());

describe("draft", () => {
  it("collects units, tenancies with paid advances and the allocable costs of the period", async () => {
    const draft = await ok(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31`);
    expect(draft).toEqual({
      propertyId: property,
      ...period,
      periodDays: 365,
      units: [
        { id: unitA, label: "A", areaCentiSqm: 6000 },
        { id: unitB, label: "B", areaCentiSqm: 4000 },
      ],
      tenancies: [
        { id: t1, unitId: unitA, days: 365, tenantCount: 1, advancesPaidCents: 120000, heatingAdvancesPaidCents: 0 },
        { id: t2, unitId: unitB, days: 184, tenantCount: 1, advancesPaidCents: 30000, heatingAdvancesPaidCents: 0 },
      ],
      costs: [
        { category: "water_supply", amountCents: 73000, lineCount: 2 },
        { category: "street_cleaning_waste", amountCents: 36500, lineCount: 1 },
        { category: "insurance", amountCents: 100000, lineCount: 1 },
      ],
      excluded: [{ category: "heating", amountCents: 50000 }],
    });
  });

  it("accepts only whole months", async () => {
    const res = await call(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-02&to=2026-12-30`);
    expect(res.body).toEqual({ code: "validation_failed", fields: ["from", "to"] });
  });
});

describe("preview and finalize", () => {
  const config = () => ({ propertyId: property, ...period, keys, personsByTenancy: { [t1]: 2, [t2]: 1 }, vacancyPersons: 1 });

  it("previews the hand-calculated shares and names missing choices", async () => {
    const result = await ok(anna, "POST", "/settlements/preview", config());
    const shares = (id: string) => Object.fromEntries(result.statements.find((s: { tenancyId: string }) => s.tenancyId === id).lines.map((l: { category: string; shareCents: number }) => [l.category, l.shareCents]));
    expect(shares(t1)).toEqual({ insurance: 60000, street_cleaning_waste: 18250, water_supply: 48667 });
    expect(shares(t2)).toEqual({ insurance: 20164, street_cleaning_waste: 9200, water_supply: 12267 });
    // T1: 1269.17 - 1200.00 = 69.17 to pay. T2: 416.31 - 300.00 = 116.31 to pay.
    expect(result.statements.map((s: { balanceCents: number }) => s.balanceCents)).toEqual([6917, 11631]);
    expect(result.landlordCents).toBe(40952);

    const missing = await call(anna, "POST", "/settlements/preview", { ...config(), keys: { insurance: { key: "area" } } });
    expect([missing.status, missing.body]).toEqual([422, { code: "settlement_key_missing", fields: ["keys.water_supply"] }]);
    const noPersons = await call(anna, "POST", "/settlements/preview", { ...config(), personsByTenancy: {}, vacancyPersons: null });
    expect(noPersons.body).toEqual({ code: "settlement_persons_missing", fields: [`personsByTenancy.${t1}`, `personsByTenancy.${t2}`, "vacancyPersons"] });
    expect(await ok(anna, "GET", "/settlements")).toEqual([]);
  });

  it("stores the settlement once and charges the balances", async () => {
    const settlement = await ok(anna, "POST", "/settlements", { ...config(), dueDate: "2027-02-15" });
    expect(settlement).toMatchObject({ propertyId: property, ...period, dueDate: "2027-02-15" });
    expect(settlement.result.ruleSetId).toBe("de-2024-01");
    expect(Object.keys(settlement.chargeIds).sort()).toEqual([t1, t2].sort());

    const charges = await ok(anna, "GET", `/charges?tenancyId=${t1}&status=open`);
    expect(charges).toEqual([
      { id: settlement.chargeIds[t1], tenancyId: t1, month: "2027-02", kind: "settlement_balance", amountCents: 6917, dueDate: "2027-02-15", cancelled: false, openCents: 6917 },
    ]);
    expect(await ok(anna, "GET", `/settlements/${settlement.id}`)).toEqual(settlement);
    expect(await ok(anna, "GET", `/settlements?propertyId=${property}`)).toEqual([
      { id: settlement.id, propertyId: property, ...period, createdAt: settlement.createdAt, statementCount: 2, cancelled: false },
    ]);

    // A second settlement overlapping the period is refused.
    const again = await call(anna, "POST", "/settlements", { ...config(), dueDate: "2027-03-15" });
    expect([again.status, again.body]).toEqual([409, { code: "conflict" }]);
  });

  it("books the paid balance as settlement income", async () => {
    const payment = await ok(anna, "POST", "/payments", { tenancyId: t1, receivedOn: "2027-02-10", amountCents: 6917 });
    expect(payment.unallocatedCents).toBe(0);
    const lines = await api.sql<{ code: string; amount: string }>(
      `SELECT a.code, l.amount_cents::text AS amount FROM payment p JOIN journal_line l ON l.entry_id = p.journal_entry_id
       JOIN account a ON a.id = l.account_id WHERE p.id = $1 ORDER BY a.code`,
      [payment.id],
    );
    expect(lines.map((l) => [l.code, l.amount])).toEqual([
      ["180000", "6917"],
      ["410850", "-6917"],
    ]);
  });

  it("weights a mid-period area change by area-days and refuses units with uncovered area days", async () => {
    // Unit B changes from 40.00 m² to 41.00 m² on 2026-06-01 (151 days at 40 m², 214 days at 41 m²).
    await ok(anna, "PUT", `/units/${unitB}/area`, { areaCentiSqm: 4100, validFrom: "2026-06-01" });
    const draft = await ok(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31`);
    // Weighted average for B = (4000*151 + 4100*214)/365 = 1481400/365 = 4059 centi-m².
    expect(draft.units.find((u: { id: string }) => u.id === unitB).areaCentiSqm).toBe(4059);
    const preview = await ok(anna, "POST", "/settlements/preview", config());
    const t1Share = preview.statements.find((s: { tenancyId: string }) => s.tenancyId === t1).lines.find((l: { category: string }) => l.category === "insurance").shareCents;
    const t2Share = preview.statements.find((s: { tenancyId: string }) => s.tenancyId === t2).lines.find((l: { category: string }) => l.category === "insurance").shareCents;
    // Area-days: A=6000*365=2190000, B_T2=4100*184=754400, B_vac=4000*151+4100*30=727000, total=3671400.
    expect(t1Share).toBe(59650);
    expect(t2Share).toBe(20548);
    expect(t1Share + t2Share).toBeLessThan(100000);

    // An extra unit without any area recorded still triggers settlement_unit_area.
    const [b] = await ok(anna, "GET", `/properties/${property}/buildings`);
    const unitNoArea = (await ok(anna, "POST", `/buildings/${b.id}/units`, { label: "C-no-area" })).id;
    expect((await call(anna, "POST", "/settlements/preview", config())).body).toEqual({ code: "settlement_unit_area", fields: [`units.${unitNoArea}`] });
    await ok(anna, "DELETE", `/units/${unitNoArea}`);
  });

  it("supports metered consumption key (including replaced meter chains), service-period costs, heating/CO2 preview, and correction statements", async () => {
    // 1. Metered consumption key across unit A (with meter replacement!) and unit B.
    const mA1 = await ok(anna, "POST", "/meters", { unitId: unitA, kind: "water_cold", measure: "m3", serialNumber: "WA-1" });
    await ok(anna, "POST", `/meters/${mA1.id}/readings`, { readingDate: "2026-01-01", value: "100" });
    const mA2 = await ok(anna, "POST", `/meters/${mA1.id}/replace`, { serialNumber: "WA-2", replacedOn: "2026-06-01", finalReading: "120", initialReading: "0" });
    await ok(anna, "POST", `/meters/${mA2.id}/readings`, { readingDate: "2026-12-31", value: "40" }); // A total = 20 + 40 = 60 m³.
    const mB = await ok(anna, "POST", "/meters", { unitId: unitB, kind: "water_cold", measure: "m3", serialNumber: "WB-1" });
    await ok(anna, "POST", `/meters/${mB.id}/readings`, { readingDate: "2026-01-01", value: "10" });
    await ok(anna, "POST", `/meters/${mB.id}/readings`, { readingDate: "2026-12-31", value: "50" }); // B total = 40 m³.

    const consPreview = await ok(anna, "POST", "/settlements/preview", {
      ...config(),
      keys: { insurance: { key: "area" }, street_cleaning_waste: { key: "units" }, water_supply: { key: "consumption" } },
    });
    // Water 730.00 split 60:40 -> A=438.00 (T1), B=292.00 (T2 184/365 = 147.20).
    const waterT1 = consPreview.statements.find((s: { tenancyId: string }) => s.tenancyId === t1).lines.find((l: { category: string }) => l.category === "water_supply").shareCents;
    const waterT2 = consPreview.statements.find((s: { tenancyId: string }) => s.tenancyId === t2).lines.find((l: { category: string }) => l.category === "water_supply").shareCents;
    expect(waterT1).toBe(43800);
    expect(waterT2).toBe(14720);

    // 2. Expense paid in 2027 with 2026 service period included when costBasis="service_period".
    await ok(anna, "POST", "/expenses", {
      paidOn: "2027-01-15",
      paidFrom: "bank",
      vendor: "Late 2026 Invoice",
      lines: [
        {
          accountCode: "630300",
          propertyId: property,
          amountCents: 20000,
          operatingCostCategory: "garden",
          servicePeriodFrom: "2026-01-01",
          servicePeriodTo: "2026-12-31",
        },
      ],
    });
    const draftPay = await ok(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31`);
    expect(draftPay.costs.some((c: { category: string }) => c.category === "garden")).toBe(false);
    const draftSvc = await ok(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31&costBasis=service_period`);
    expect(draftSvc.costs.find((c: { category: string }) => c.category === "garden")?.amountCents).toBe(20000);

    // 3. Heating & CO2 preview (heating expense 500.00 recorded in beforeAll).
    const heating = await ok(anna, "POST", "/settlements/heating-preview", {
      propertyId: property,
      ...period,
      heatingConsumptionSharePercent: 70,
      heatingConsumptionByUnit: { [unitA]: 700, [unitB]: 300 },
      co2: { co2CostCents: 10000, totalCo2Grams: 3000000 },
    });
    expect(heating.co2.tier).toBe(5);
    expect(heating.co2.landlordShareCents).toBe(4000);
    expect(heating.heatingTotalCents).toBe(46000);
    const sumHeating = heating.statements.reduce((s: number, x: { totalCents: number }) => s + x.totalCents, 0) + heating.landlord.totalCents;
    expect(sumHeating).toBe(50000);

    // 4. Correction settlement superseding the finalized 2026 settlement with the late 2026 garden expense.
    const [orig] = await ok(anna, "GET", `/settlements?propertyId=${property}`);
    const corrected = await ok(anna, "POST", `/settlements/${orig.id}/correct`, {
      ...config(),
      costBasis: "service_period",
      keys: { ...keys, garden: { key: "units" } },
      dueDate: "2027-03-15",
    });
    expect(corrected.correctsSettlementId).toBe(orig.id);
    expect(corrected.result.correction.previousSettlementId).toBe(orig.id);
    // Original settlement is now marked superseded and cannot be corrected a second time.
    expect((await ok(anna, "GET", `/settlements/${orig.id}`)).superseded).toBe(true);
    expect((await call(anna, "POST", `/settlements/${orig.id}/correct`, { ...config(), dueDate: "2027-03-20" })).status).toBe(409);
  });

  it("keeps settlements apart between organizations and immutable", async () => {
    const [summary] = await ok(anna, "GET", "/settlements");
    expect((await call(ben, "GET", `/settlements/${summary.id}`)).status).toBe(404);
    expect((await call(ben, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31`)).status).toBe(404);
    expect(await ok(ben, "GET", "/settlements")).toEqual([]);

    const [row] = await api.sql<{ tenant_id: string }>("SELECT tenant_id FROM settlement LIMIT 1");
    await api.sql("BEGIN");
    try {
      await api.sql("SET LOCAL ROLE hv_app");
      await api.sql("SELECT set_config('app.tenant_id', $1, true)", [row!.tenant_id]);
      await expect(api.sql("UPDATE settlement SET due_date = '2030-01-01'")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await api.sql("ROLLBACK");
    }
  });
});

describe("audit regression guards", () => {
  it("prorates service_period costs across partial overlap, allows same-month correction settlements, blocks cancelling superseded settlements, and excludes superseded settlements from § 35a", async () => {
    const p2 = (await ok(anna, "POST", "/properties", { name: "Oak Lane 2" })).id;
    const b2 = (await ok(anna, "POST", `/properties/${p2}/buildings`, { street: "Oak Lane 2", postalCode: "12345", city: "Sampletown" })).id;
    const u2 = (await ok(anna, "POST", `/buildings/${b2}/units`, { label: "1", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Regression" })).id;
    const ten = (await ok(anna, "POST", "/tenancies", { unitId: u2, startDate: "2026-01-01", personIds: [pers], baseRentCents: 50000, operatingCostAdvanceCents: 0 })).id;

    // 365-day service period (2026-07-01..2027-06-30): 184 days fall in 2026 -> round(36500 * 184 / 365) = 18400 cents.
    await ok(anna, "POST", "/expenses", {
      paidOn: "2027-01-10",
      paidFrom: "bank",
      lines: [
        {
          accountCode: "630300",
          propertyId: p2,
          amountCents: 36500,
          operatingCostCategory: "garden",
          section35aHouseholdCents: 36500,
          servicePeriodFrom: "2026-07-01",
          servicePeriodTo: "2027-06-30",
        },
      ],
    });

    const p2Keys = { garden: { key: "area" as const }, chimney_cleaning: { key: "area" as const } };
    const prev = await ok(anna, "POST", "/settlements/preview", {
      propertyId: p2,
      ...period,
      costBasis: "service_period",
      keys: p2Keys,
    });
    expect(prev.statements[0].totalCents).toBe(18400);
    expect(prev.statements[0].section35a).toEqual({ householdCents: 18400, craftsmanCents: 0 });

    const s1 = await ok(anna, "POST", "/settlements", {
      propertyId: p2,
      ...period,
      costBasis: "service_period",
      keys: p2Keys,
      dueDate: "2027-02-10",
    });

    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-08-01",
      paidFrom: "bank",
      lines: [
        {
          accountCode: "632200",
          propertyId: p2,
          amountCents: 10000,
          operatingCostCategory: "chimney_cleaning",
          section35aCraftsmanCents: 10000,
          servicePeriodFrom: "2026-01-01",
          servicePeriodTo: "2026-12-31",
        },
      ],
    });

    // Same-month correction settlement (both due dates in 2027-02): succeeds with partial unique index,
    // cancels s1's unpaid charge, and issues a replacement 28400 charge (corrected 28400 - 0 net paid).
    const s2 = await ok(anna, "POST", `/settlements/${s1.id}/correct`, {
      propertyId: p2,
      ...period,
      costBasis: "service_period",
      keys: p2Keys,
      dueDate: "2027-02-20",
    });
    expect(s2.result.correction.lines[0]).toEqual({
      tenancyId: ten,
      previousBalanceCents: 18400,
      correctedBalanceCents: 28400,
      deltaBalanceCents: 28400,
    });
    expect(await ok(anna, "GET", `/charges?tenancyId=${ten}&status=open`)).toHaveLength(1);

    // Superseded original settlement cannot be cancelled.
    expect((await call(anna, "POST", `/settlements/${s1.id}/cancel`)).status).toBe(409);

    // Section 35a report includes only the active correction settlement s2, not superseded s1.
    const s35 = (await ok(anna, "GET", `/tax/section-35a?year=2026&propertyId=${p2}`)) as {
      properties: { tenancyShares: { settlementId: string; tenancyId: string; householdCents: number; craftsmanCents: number }[] }[];
    };
    expect(s35.properties[0]!.tenancyShares).toEqual([
      { settlementId: s2.id, from: "2026-01-01", to: "2026-12-31", tenancyId: ten, householdCents: 18400, craftsmanCents: 10000 },
    ]);
  });

  it("clamps prorated § 35a labour shares when service_period rounding causes household + craftsman > amount", async () => {
    const p3 = (await ok(anna, "POST", "/properties", { name: "Clamp Lane 3" })).id;
    const b3 = (await ok(anna, "POST", `/properties/${p3}/buildings`, { street: "Clamp Lane 3", postalCode: "12345", city: "Sampletown" })).id;
    const u3 = (await ok(anna, "POST", `/buildings/${b3}/units`, { label: "1", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Clamp" })).id;
    await ok(anna, "POST", "/tenancies", { unitId: u3, startDate: "2026-01-01", personIds: [pers], baseRentCents: 50000, operatingCostAdvanceCents: 0 });

    // 184/365 of 10000 = 5041, while 184/365 of 5000 = 2521 each (2521 + 2521 = 5042 > 5041).
    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-12-01",
      paidFrom: "bank",
      lines: [
        {
          accountCode: "630300",
          propertyId: p3,
          amountCents: 10000,
          operatingCostCategory: "garden",
          section35aHouseholdCents: 5000,
          section35aCraftsmanCents: 5000,
          servicePeriodFrom: "2026-07-01",
          servicePeriodTo: "2027-06-30",
        },
      ],
    });

    const prev = await ok(anna, "POST", "/settlements/preview", {
      propertyId: p3,
      ...period,
      costBasis: "service_period",
      keys: { garden: { key: "area" as const } },
    });
    expect(prev.statements[0].totalCents).toBe(5041);
    expect(prev.statements[0].section35a).toEqual({ householdCents: 2521, craftsmanCents: 2520 });
  });

  it("preserves removed-tenancy refund credit across multi-step correction chains (s1 -> s2 -> s3)", async () => {
    const p4 = (await ok(anna, "POST", "/properties", { name: "Chain Lane 4" })).id;
    const b4 = (await ok(anna, "POST", `/properties/${p4}/buildings`, { street: "Chain Lane 4", postalCode: "12345", city: "Sampletown" })).id;
    const u4 = (await ok(anna, "POST", `/buildings/${b4}/units`, { label: "1", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const u4b = (await ok(anna, "POST", `/buildings/${b4}/units`, { label: "2", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Chain" })).id;
    const pers2 = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Stay" })).id;
    const ten = (await ok(anna, "POST", "/tenancies", { unitId: u4, startDate: "2026-01-01", personIds: [pers], baseRentCents: 50000, operatingCostAdvanceCents: 0 })).id;
    const ten2 = (await ok(anna, "POST", "/tenancies", { unitId: u4b, startDate: "2026-01-01", personIds: [pers2], baseRentCents: 50000, operatingCostAdvanceCents: 0 })).id;

    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-09-01",
      paidFrom: "bank",
      lines: [{ accountCode: "630300", propertyId: p4, amountCents: 10000, operatingCostCategory: "garden" }],
    });

    const halfYear = { from: "2026-07-01", to: "2026-12-31" };
    const s1 = await ok(anna, "POST", "/settlements", {
      propertyId: p4,
      ...halfYear,
      keys: { garden: { key: "area" as const } },
      dueDate: "2027-02-01",
    });
    // Tenant pays s1's 5000 settlement balance.
    await ok(anna, "POST", "/payments", { tenancyId: ten, receivedOn: "2027-02-05", amountCents: 5000 });

    // End the first tenancy before the settlement period so it disappears from s2 and s3 while ten2 remains.
    await ok(anna, "POST", `/tenancies/${ten}/end`, { endDate: "2026-06-30" });

    const s2 = await ok(anna, "POST", `/settlements/${s1.id}/correct`, {
      propertyId: p4,
      ...halfYear,
      keys: { garden: { key: "area" as const } },
      dueDate: "2027-02-10",
    });
    expect(s2.result.correction.lines).toEqual(
      expect.arrayContaining([
        { tenancyId: ten, previousBalanceCents: 5000, correctedBalanceCents: 0, deltaBalanceCents: -5000 },
        { tenancyId: ten2, previousBalanceCents: 5000, correctedBalanceCents: 5000, deltaBalanceCents: 5000 },
      ]),
    );

    // A second correction s3 (without refunding yet) must still carry forward the -5000 refund credit for ten.
    const s3 = await ok(anna, "POST", `/settlements/${s2.id}/correct`, {
      propertyId: p4,
      ...halfYear,
      keys: { garden: { key: "area" as const } },
      dueDate: "2027-02-20",
    });
    expect(s3.result.correction.lines).toEqual(
      expect.arrayContaining([
        { tenancyId: ten, previousBalanceCents: 0, correctedBalanceCents: 0, deltaBalanceCents: -5000 },
      ]),
    );

    // Refunding against s3 succeeds for the full 5000.
    const refund = await ok(anna, "POST", `/tenancies/${ten}/refunds`, {
      paidOn: "2027-02-25",
      reason: "settlement",
      settlementId: s3.id,
    });
    expect(refund.amountCents).toBe(5000);
  });

  it("rejects consumption settlement when an active meter in a swap chain has fewer than two readings", async () => {
    const p5 = (await ok(anna, "POST", "/properties", { name: "Swap Lane 5" })).id;
    const b5 = (await ok(anna, "POST", `/properties/${p5}/buildings`, { street: "Swap Lane 5", postalCode: "12345", city: "Sampletown" })).id;
    const u5 = (await ok(anna, "POST", `/buildings/${b5}/units`, { label: "1", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Swap" })).id;
    await ok(anna, "POST", "/tenancies", { unitId: u5, startDate: "2026-01-01", personIds: [pers], baseRentCents: 50000, operatingCostAdvanceCents: 0 });

    const m1 = (await ok(anna, "POST", "/meters", { unitId: u5, kind: "water_cold", measure: "m3", serialNumber: "W-1" })).id;
    await ok(anna, "POST", `/meters/${m1}/readings`, { readingDate: "2025-12-31", value: "100" });
    await ok(anna, "POST", `/meters/${m1}/replace`, {
      serialNumber: "W-2",
      replacedOn: "2026-06-30",
      finalReading: "150",
      initialReading: "0",
    });

    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-10-01",
      paidFrom: "bank",
      lines: [{ accountCode: "632800", propertyId: p5, amountCents: 10000, operatingCostCategory: "water_supply" }],
    });

    // M2 has only its initial reading on 2026-06-30, so unit u5's water consumption is incomplete.
    const bad = await call(anna, "POST", "/settlements/preview", {
      propertyId: p5,
      ...period,
      keys: { water_supply: { key: "consumption" as const, meterKind: "water_cold" as const } },
    });
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({ code: "settlement_key_missing" });
  });

  it("finalizes and corrects a combined BetrKV, HeizkostenV (degree days), and non-residential § 8 CO2KostAufG settlement", async () => {
    const p6 = (await ok(anna, "POST", "/properties", { name: "Combined Lane 6" })).id;
    const b6 = (await ok(anna, "POST", `/properties/${p6}/buildings`, { street: "Combined Lane 6", postalCode: "12345", city: "Sampletown" })).id;
    const u1 = (await ok(anna, "POST", `/buildings/${b6}/units`, { label: "Unit 1", area: { areaCentiSqm: 6000, validFrom: "2020-01-01" } })).id;
    const u2 = (await ok(anna, "POST", `/buildings/${b6}/units`, { label: "Unit 2", area: { areaCentiSqm: 4000, validFrom: "2020-01-01" } })).id;
    const pers = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Combined" })).id;
    const tenU1 = await ok(anna, "POST", "/tenancies", {
      unitId: u1,
      startDate: "2026-01-01",
      personIds: [pers],
      baseRentCents: 50000,
      operatingCostAdvanceCents: 10000,
      heatingCostAdvanceCents: 8000,
    });
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });
    await ok(anna, "POST", "/payments", { tenancyId: tenU1.id, receivedOn: "2026-01-05", amountCents: 68000 });

    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-03-01",
      paidFrom: "bank",
      lines: [{ accountCode: "640000", propertyId: p6, amountCents: 10000, operatingCostCategory: "insurance" }],
    });
    await ok(anna, "POST", "/expenses", {
      paidOn: "2026-06-01",
      paidFrom: "bank",
      lines: [{ accountCode: "632000", propertyId: p6, amountCents: 50000, operatingCostCategory: "heating" }],
    });

    const combined = await ok(anna, "POST", "/settlements", {
      propertyId: p6,
      ...period,
      keys: { insurance: { key: "area" } },
      heating: {
        heatingConsumptionSharePercent: 70,
        heatingBaseProration: "degree_days",
        heatingConsumptionByUnit: { [u1]: 700, [u2]: 300 },
        co2: { co2CostCents: 10000, totalCo2Grams: 3000000, buildingType: "non_residential" },
      },
      dueDate: "2027-02-28",
    });

    expect(combined.result.heating).toMatchObject({
      heatingTotalCents: 45000,
      hotWaterTotalCents: 0,
      heatingConsumptionSharePercent: 70,
      co2: {
        tier: 0,
        landlordPercent: 50,
        tenantPercent: 50,
        landlordShareCents: 5000,
        tenantShareCents: 5000,
      },
    });
    const totalAllocated =
      combined.result.statements.reduce((s: number, st: { totalCents: number }) => s + st.totalCents, 0) + combined.result.landlordCents;
    expect(totalAllocated).toBe(60000);
    expect(await ok(anna, "GET", `/settlements/${combined.id}`)).toEqual(combined);

    // Correct the combined settlement with changed heating consumption split (600/400 instead of 700/300).
    const corrected = await ok(anna, "POST", `/settlements/${combined.id}/correct`, {
      propertyId: p6,
      ...period,
      keys: { insurance: { key: "area" } },
      heating: {
        heatingConsumptionSharePercent: 70,
        heatingBaseProration: "degree_days",
        heatingConsumptionByUnit: { [u1]: 600, [u2]: 400 },
        co2: { co2CostCents: 10000, totalCo2Grams: 3000000, buildingType: "non_residential" },
      },
      dueDate: "2027-03-15",
    });
    expect(corrected.correctsSettlementId).toBe(combined.id);
    expect((await ok(anna, "GET", `/settlements/${combined.id}`)).superseded).toBe(true);
    // Heating consumption pool is 70% of 45000 = 31500; shifting u1 from 70% to 60% reduces the balance from 18150 to 15000.
    // Because the prior 18150 balance charge was unpaid and cancelled, the effective net cash delta equals the full corrected balance (15000).
    expect(corrected.result.correction.lines).toEqual([
      {
        tenancyId: tenU1.id,
        previousBalanceCents: 18150,
        correctedBalanceCents: 15000,
        deltaBalanceCents: 15000,
      },
    ]);
  });
});
