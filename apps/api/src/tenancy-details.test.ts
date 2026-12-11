import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

let api: TestApp;
let anna: string;
let ben: string;
let unit: string;
let person: string;
let property: string;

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
const tenancyOn = async (id: string, day: string) => (await ok(anna, "GET", `/tenancies?on=${day}`)).find((t: { id: string }) => t.id === id);

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));
  property = (await ok(anna, "POST", "/properties", { name: "P" })).id;
  const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "S 1", postalCode: "1", city: "C" });
  unit = (await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "U", area: { areaCentiSqm: 5000, validFrom: "2020-01-01" } })).id;
  person = (await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Sample" })).id;
});

afterAll(() => api.close());

describe("deposit and occupants", () => {
  it("are recorded on the tenancy, occupants over time", async () => {
    const t = await ok(anna, "POST", "/tenancies", { unitId: unit, startDate: "2025-01-01", personIds: [person], baseRentCents: 50000 });
    expect(t).toMatchObject({ depositCents: null, depositHeld: null, occupants: null });
    expect(await ok(anna, "PUT", `/tenancies/${t.id}/deposit`, { depositCents: 150000, depositHeld: "Savings account" })).toMatchObject({ depositCents: 150000, depositHeld: "Savings account" });

    await ok(anna, "PUT", `/tenancies/${t.id}/occupants`, { persons: 2, validFrom: "2025-01-01" });
    await ok(anna, "PUT", `/tenancies/${t.id}/occupants`, { persons: 3, validFrom: "2026-04-01" });
    expect((await tenancyOn(t.id, "2026-03-31")).occupants).toBe(2);
    expect((await tenancyOn(t.id, "2026-04-01")).occupants).toBe(3);
    expect((await call(anna, "PUT", `/tenancies/${t.id}/occupants`, { persons: 1, validFrom: "2024-12-31" })).body).toEqual({ code: "validation_failed", fields: ["validFrom"] });
    expect((await call(ben, "PUT", `/tenancies/${t.id}/deposit`, { depositCents: 1 })).status).toBe(404);

    // The settlement prefills persons with the occupants at the start of the period.
    await ok(anna, "POST", "/expenses", { paidOn: "2026-02-01", paidFrom: "bank", lines: [{ accountCode: "640000", propertyId: property, amountCents: 1000, operatingCostCategory: "insurance" }] });
    const draft = await ok(anna, "GET", `/settlements/draft?propertyId=${property}&from=2026-01-01&to=2026-12-31`);
    expect(draft.tenancies[0].tenantCount).toBe(2);
  });

  it("are cut off when the tenancy ends, with the rent", async () => {
    const [t] = await ok(anna, "GET", "/tenancies?on=2026-01-01");
    await ok(anna, "PUT", `/tenancies/${t.id}/rent`, { kind: "base_rent", amountCents: 55000, validFrom: "2026-09-01" });
    await ok(anna, "POST", `/tenancies/${t.id}/end`, { endDate: "2026-06-30" });
    const rows = await api.sql<{ tbl: string; valid: string }>(
      `SELECT 'rent' AS tbl, valid::text FROM rent_component WHERE tenancy_id = $1
       UNION ALL SELECT 'occupants', valid::text FROM tenancy_occupants WHERE tenancy_id = $1 ORDER BY 1, 2`,
      [t.id],
    );
    // The raise from September is gone; everything ends with the last day, 30 June 2026.
    expect(rows).toEqual([
      { tbl: "occupants", valid: "[2025-01-01,2026-04-01)" },
      { tbl: "occupants", valid: "[2026-04-01,2026-07-01)" },
      { tbl: "rent", valid: "[2025-01-01,2026-07-01)" },
    ]);
  });
});

describe("deleting a tenancy", () => {
  it("works for one entered by mistake, not once charges exist", async () => {
    const mistake = await ok(anna, "POST", "/tenancies", { unitId: unit, startDate: "2027-01-01", personIds: [person], baseRentCents: 1 });
    await ok(anna, "PUT", `/tenancies/${mistake.id}/occupants`, { persons: 1, validFrom: "2027-01-01" });
    expect((await call(ben, "DELETE", `/tenancies/${mistake.id}`)).status).toBe(404);
    expect((await call(anna, "DELETE", `/tenancies/${mistake.id}`)).status).toBe(204);
    expect(await tenancyOn(mistake.id, "2027-01-01")).toBeUndefined();

    const [used] = await ok(anna, "GET", "/tenancies?on=2026-01-01");
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });
    expect(await call(anna, "DELETE", `/tenancies/${used.id}`)).toEqual({ status: 409, body: { code: "conflict" } });
  });
});

describe("meter readings", () => {
  it("must lie between the readings before and after", async () => {
    const meter = await ok(anna, "POST", "/meters", { unitId: unit, kind: "water_cold", measure: "m3", serialNumber: "W-1" });
    await ok(anna, "POST", `/meters/${meter.id}/readings`, { readingDate: "2026-01-01", value: "100.5" });
    await ok(anna, "POST", `/meters/${meter.id}/readings`, { readingDate: "2026-12-31", value: "180" });
    const lower = await call(anna, "POST", `/meters/${meter.id}/readings`, { readingDate: "2026-06-30", value: "99" });
    expect([lower.status, lower.body]).toEqual([422, { code: "reading_not_plausible", fields: ["value"] }]);
    expect((await call(anna, "POST", `/meters/${meter.id}/readings`, { readingDate: "2026-06-30", value: "180.001" })).status).toBe(422);
    expect((await call(anna, "POST", `/meters/${meter.id}/readings`, { readingDate: "2026-06-30", value: "140" })).status).toBe(201);
  });

  it("supports meter replacement chains with continuous readings", async () => {
    const oldMeter = await ok(anna, "POST", "/meters", { unitId: unit, kind: "water_hot", measure: "m3", serialNumber: "WH-OLD" });
    await ok(anna, "POST", `/meters/${oldMeter.id}/readings`, { readingDate: "2026-01-01", value: "50" });

    // Implausible final reading below previous is rejected.
    expect((await call(anna, "POST", `/meters/${oldMeter.id}/replace`, { serialNumber: "WH-NEW", replacedOn: "2026-06-01", finalReading: "40", initialReading: "0" })).status).toBe(422);

    const replacement = await ok(anna, "POST", `/meters/${oldMeter.id}/replace`, {
      serialNumber: "WH-NEW",
      replacedOn: "2026-06-01",
      finalReading: "85.5",
      initialReading: "0.2",
    });
    expect(replacement).toMatchObject({ unitId: unit, kind: "water_hot", serialNumber: "WH-NEW", replacedMeterId: oldMeter.id, replacedOn: "2026-06-01" });
    expect((await ok(anna, "GET", `/meters/${oldMeter.id}/readings`)).map((r: { value: string }) => r.value)).toEqual(["50", "85.5"]);
    expect((await ok(anna, "GET", `/meters/${replacement.id}/readings`)).map((r: { value: string }) => r.value)).toEqual(["0.2"]);

    // A meter cannot be replaced twice.
    expect((await call(anna, "POST", `/meters/${oldMeter.id}/replace`, { serialNumber: "WH-NEW-2", replacedOn: "2026-07-01", finalReading: "90", initialReading: "0" })).status).toBe(409);
  });
});

describe("owners, rooms, co-ownership, deposit interest and graduated/indexed rent", () => {
  it("manages owners linked to properties and unit rooms / co-ownership shares", async () => {
    const owner = await ok(anna, "POST", "/owners", { name: "Erika Owner", city: "Munich", taxId: "DE123" });
    expect(owner).toMatchObject({ name: "Erika Owner", city: "Munich", taxId: "DE123" });
    expect((await ok(ben, "GET", "/owners"))).toEqual([]);

    const ownedProp = await ok(anna, "POST", "/properties", { name: "Owned House", ownerId: owner.id });
    expect(ownedProp.ownerId).toBe(owner.id);
    // Owner still referenced by property cannot be deleted.
    expect((await call(anna, "DELETE", `/owners/${owner.id}`)).status).toBe(409);

    const bld = await ok(anna, "POST", `/properties/${ownedProp.id}/buildings`, { street: "Owner St 1", postalCode: "80331", city: "Munich" });
    const unitRich = await ok(anna, "POST", `/buildings/${bld.id}/units`, {
      label: "Apt 1",
      roomsTenths: 25,
      coOwnershipNumerator: 125,
      coOwnershipDenominator: 1000,
    });
    expect(unitRich).toMatchObject({ roomsTenths: 25, coOwnershipNumerator: 125, coOwnershipDenominator: 1000 });
    expect((await call(anna, "POST", `/buildings/${bld.id}/units`, { label: "Bad MEA", coOwnershipNumerator: 1200, coOwnershipDenominator: 1000 })).status).toBe(400);
  });

  it("checks § 551 BGB deposit cap, books deposit interest to 355000, enforces L4 increase dates, and runs graduated/indexed rent", async () => {
    const prop = await ok(anna, "POST", "/properties", { name: "Rent Rules House" });
    const bld = await ok(anna, "POST", `/properties/${prop.id}/buildings`, { street: "Rules St 1", postalCode: "10115", city: "Berlin" });
    const uGrad = (await ok(anna, "POST", `/buildings/${bld.id}/units`, { label: "Grad" })).id;
    const uIdx = (await ok(anna, "POST", `/buildings/${bld.id}/units`, { label: "Idx" })).id;

    // Graduated tenancy: 1000.00 base rent; deposit 3500.00 exceeds 3x base rent (§ 551 (1) BGB).
    const tGrad = await ok(anna, "POST", "/tenancies", { unitId: uGrad, startDate: "2024-01-01", rentType: "graduated", personIds: [person], baseRentCents: 100000 });
    const overDeposit = await ok(anna, "PUT", `/tenancies/${tGrad.id}/deposit`, { depositCents: 350000, depositHeld: "Kautionskonto" });
    expect(overDeposit.depositExceedsLimit).toBe(true);
    const okDeposit = await ok(anna, "PUT", `/tenancies/${tGrad.id}/deposit`, { depositCents: 300000, depositHeld: "Kautionskonto" });
    expect(okDeposit.depositExceedsLimit).toBeUndefined();

    // Deposit interest books 180000 -> 355000 (not income) and shows on tenancy.
    const interest = await ok(anna, "POST", `/tenancies/${tGrad.id}/deposit-interest`, { creditedOn: "2025-12-31", amountCents: 2450, note: "2025 interest" });
    expect(interest).toMatchObject({ amountCents: 2450, reversed: false });
    expect((await tenancyOn(tGrad.id, "2026-01-01")).depositInterestCents).toBe(2450);
    const lines = await api.sql<{ code: string; amount: string }>(
      `SELECT a.code, l.amount_cents::text AS amount FROM deposit_interest d JOIN journal_line l ON l.entry_id = d.journal_entry_id
       JOIN account a ON a.id = l.account_id WHERE d.id = $1 ORDER BY a.code`,
      [interest.id],
    );
    expect(lines.map((l) => [l.code, l.amount])).toEqual([
      ["180000", "2450"],
      ["355000", "-2450"],
    ]);
    await ok(anna, "POST", `/deposit-interest/${interest.id}/reverse`, { bookingDate: "2026-01-05" });
    expect((await tenancyOn(tGrad.id, "2026-01-06")).depositInterestCents).toBeUndefined();

    // L4: mode "increase" refuses past date; "correction" allows past date.
    expect((await call(anna, "PUT", `/tenancies/${tGrad.id}/rent`, { kind: "base_rent", amountCents: 105000, validFrom: "2024-06-01", mode: "increase" })).status).toBe(400);
    expect((await call(anna, "PUT", `/tenancies/${tGrad.id}/rent`, { kind: "base_rent", amountCents: 100000, validFrom: "2024-06-01", mode: "correction" })).status).toBe(200);

    // Graduated steps (§ 557a BGB): < 12 months rejected, >= 12 months accepted.
    expect((await call(anna, "POST", `/tenancies/${tGrad.id}/graduated-steps`, { steps: [{ validFrom: "2024-11-01", amountCents: 105000 }] })).status).toBe(400);
    await ok(anna, "POST", `/tenancies/${tGrad.id}/graduated-steps`, {
      steps: [
        { validFrom: "2025-01-01", amountCents: 105000 },
        { validFrom: "2026-01-01", amountCents: 110000 },
      ],
    });
    expect((await tenancyOn(tGrad.id, "2025-06-01")).rent.base_rent).toBe(105000);
    expect((await tenancyOn(tGrad.id, "2026-06-01")).rent.base_rent).toBe(110000);

    // Indexed rent (§ 557b BGB): VPI 115.0 -> 120.75 (+5.00%) raises 1000.00 -> 1050.00.
    const tIdx = await ok(anna, "POST", "/tenancies", { unitId: uIdx, startDate: "2024-01-01", rentType: "indexed", personIds: [person], baseRentCents: 100000 });
    await ok(anna, "PUT", `/tenancies/${tIdx.id}/index-base`, { baseCpi: "115.0", baseDate: "2024-01-01" });
    // Waiting period < 12 months rejected.
    expect((await call(anna, "POST", `/tenancies/${tIdx.id}/index-adjustment`, { currentCpi: "120.75", effectiveDate: "2024-12-01", apply: false })).status).toBe(400);
    const preview = await ok(anna, "POST", `/tenancies/${tIdx.id}/index-adjustment`, { currentCpi: "120.75", effectiveDate: "2025-02-01", apply: false });
    expect(preview).toEqual({
      baseCpi: "115",
      currentCpi: "120.75",
      baseDate: "2024-01-01",
      effectiveDate: "2025-02-01",
      previousRentCents: 100000,
      newRentCents: 105000,
      changePercent: 5,
      applied: false,
    });
    const applied = await ok(anna, "POST", `/tenancies/${tIdx.id}/index-adjustment`, { currentCpi: "120.75", effectiveDate: "2025-02-01", apply: true });
    expect(applied.applied).toBe(true);
    expect((await tenancyOn(tIdx.id, "2025-02-01")).rent.base_rent).toBe(105000);
    expect((await tenancyOn(tIdx.id, "2025-02-01")).indexBaseCpi).toBe("120.75");
  });
});
