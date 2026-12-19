import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

let api: TestApp;
let anna: string;
let ben: string;
let tenancy: string;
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

/** Ledger lines of an entry as account code and amount, with full rights. */
const linesOf = (entryId: string) =>
  api.sql<{ code: string; amount: string; property_id: string }>(
    `SELECT a.code, l.amount_cents::text AS amount, l.property_id FROM journal_line l JOIN account a ON a.id = l.account_id
     WHERE l.entry_id = $1 ORDER BY a.code, l.amount_cents`,
    [entryId],
  );
const entryOf = async (paymentId: string) =>
  (await api.sql<{ journal_entry_id: string; reversal_entry_id: string | null }>("SELECT journal_entry_id, reversal_entry_id FROM payment WHERE id = $1", [paymentId]))[0]!;

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));

  property = (await ok(anna, "POST", "/properties", { name: "Linden Street 5" })).id;
  const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 5", postalCode: "12345", city: "Sampletown" });
  const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "GF left" });
  const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Sample" });
  // Moves in on 15 February 2026: 700.00 base rent, 150.00 operating cost advance, 80.00 heating cost advance.
  tenancy = (
    await ok(anna, "POST", "/tenancies", {
      unitId: unit.id,
      startDate: "2026-02-15",
      personIds: [person.id],
      baseRentCents: 70000,
      operatingCostAdvanceCents: 15000,
      heatingCostAdvanceCents: 8000,
    })
  ).id;
  // Base rent rises to 760.00 from 1 April 2026.
  await ok(anna, "PUT", `/tenancies/${tenancy}/rent`, { kind: "base_rent", amountCents: 76000, validFrom: "2026-04-01" });
});

afterAll(() => api.close());

describe("rent charges", () => {
  it("are prorated in the first month", async () => {
    // February 2026: 14 of 28 days, exactly half of each amount. Due on the third working day from
    // the move-in on Sunday 15 February: Mon 16, Tue 17, Wed 18 (§ 556b (1) BGB).
    const charges = await ok(anna, "POST", "/charges/generate", { month: "2026-02" });
    expect(charges.map((c: { kind: string; amountCents: number; dueDate: string; openCents: number }) => [c.kind, c.amountCents, c.dueDate, c.openCents])).toEqual([
      ["base_rent", 35000, "2026-02-18", 35000],
      ["operating_cost_advance", 7500, "2026-02-18", 7500],
      ["heating_cost_advance", 4000, "2026-02-18", 4000],
    ]);
  });

  it("are created once per month, however often the month is run", async () => {
    expect(await ok(anna, "POST", "/charges/generate", { month: "2026-03" })).toHaveLength(3);
    expect(await ok(anna, "POST", "/charges/generate", { month: "2026-03" })).toEqual([]);
    expect(await ok(anna, "POST", "/charges/generate", { month: "2026-04" })).toHaveLength(3);
    const april = await ok(anna, "GET", `/charges?month=2026-04&tenancyId=${tenancy}`);
    expect(april.find((c: { kind: string }) => c.kind === "base_rent").amountCents).toBe(76000);
  });

  it("are not created before the tenancy and not for another organization", async () => {
    expect(await ok(anna, "POST", "/charges/generate", { month: "2026-01" })).toEqual([]);
    expect(await ok(ben, "POST", "/charges/generate", { month: "2026-03" })).toEqual([]);
    expect(await ok(ben, "GET", "/charges")).toEqual([]);
  });

  it("validate the month", async () => {
    expect((await call(anna, "POST", "/charges/generate", { month: "2026-13" })).body).toEqual({ code: "validation_failed", fields: ["month"] });
    expect((await call(anna, "GET", "/charges?month=2026-1")).status).toBe(400);
  });
});

describe("payments", () => {
  // Charged for February to April: 465.00 + 930.00 + 990.00 = 2385.00
  it("cover the oldest charges first and book income per component", async () => {
    // 600.00: February in full (465.00), then March base rent 135.00 of 700.00.
    const payment = await ok(anna, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-03-03", amountCents: 60000, reference: "Rent" });
    expect(payment).toMatchObject({ amountCents: 60000, unallocatedCents: 0, reversed: false, reference: "Rent" });
    expect(payment.allocations.map((a: { amountCents: number }) => a.amountCents).sort((a: number, b: number) => a - b)).toEqual([4000, 7500, 13500, 35000]);

    // Bank 600.00 against base rent 350.00 + 135.00 and advances 75.00 + 40.00.
    const lines = await linesOf((await entryOf(payment.id)).journal_entry_id);
    expect(lines.map((l) => [l.code, l.amount])).toEqual([
      ["180000", "60000"],
      ["410500", "-48500"],
      ["410800", "-11500"],
    ]);
    expect(lines.every((l) => l.property_id === property)).toBe(true);

    const open = await ok(anna, "GET", `/charges?tenancyId=${tenancy}&status=open`);
    expect(open.map((c: { month: string; kind: string; openCents: number }) => [c.month, c.kind, c.openCents])).toEqual([
      ["2026-03", "base_rent", 56500],
      ["2026-03", "operating_cost_advance", 15000],
      ["2026-03", "heating_cost_advance", 8000],
      ["2026-04", "base_rent", 76000],
      ["2026-04", "operating_cost_advance", 15000],
      ["2026-04", "heating_cost_advance", 8000],
    ]);
  });

  it("follow explicit allocations and keep the rest as tenant credit", async () => {
    const [aprilHeating] = (await ok(anna, "GET", `/charges?tenancyId=${tenancy}&month=2026-04`)).filter((c: { kind: string }) => c.kind === "heating_cost_advance");
    const payment = await ok(anna, "POST", "/payments", {
      tenancyId: tenancy,
      receivedOn: "2026-04-02",
      amountCents: 10000,
      allocations: [{ chargeId: aprilHeating.id, amountCents: 8000 }],
    });
    expect(payment.unallocatedCents).toBe(2000);
    const lines = await linesOf((await entryOf(payment.id)).journal_entry_id);
    expect(lines.map((l) => [l.code, l.amount])).toEqual([
      ["180000", "10000"],
      ["350000", "-2000"],
      ["410800", "-8000"],
    ]);
    // Charged 2385.00, paid 700.00, open 2385.00 - 600.00 - 80.00 = 1705.00, credit 20.00.
    expect(await ok(anna, "GET", `/tenancies/${tenancy}/balance`)).toEqual({
      tenancyId: tenancy,
      chargedCents: 238500,
      paidCents: 70000,
      openCents: 170500,
      creditCents: 2000,
    });
  });

  it("refuse allocations beyond the open amount or to unknown charges", async () => {
    const charges = await ok(anna, "GET", `/charges?tenancyId=${tenancy}&month=2026-04`);
    const heating = charges.find((c: { kind: string }) => c.kind === "heating_cost_advance");
    const base = charges.find((c: { kind: string }) => c.kind === "base_rent");
    const over = await call(anna, "POST", "/payments", {
      tenancyId: tenancy,
      receivedOn: "2026-04-03",
      amountCents: 100000,
      allocations: [{ chargeId: base.id, amountCents: 1000 }, { chargeId: heating.id, amountCents: 1 }],
    });
    expect([over.status, over.body]).toEqual([409, { code: "allocation_exceeds_open_amount", fields: ["allocations.1.amountCents"] }]);

    const unknown = await call(anna, "POST", "/payments", {
      tenancyId: tenancy,
      receivedOn: "2026-04-03",
      amountCents: 100,
      allocations: [{ chargeId: "00000000-0000-4000-8000-000000000000", amountCents: 100 }],
    });
    expect([unknown.status, unknown.body]).toEqual([404, { code: "not_found", fields: ["allocations.0.chargeId"] }]);

    const tooMuch = await call(anna, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-04-03", amountCents: 100, allocations: [{ chargeId: base.id, amountCents: 101 }] });
    expect(tooMuch.body).toEqual({ code: "validation_failed", fields: ["allocations"] });
    expect((await call(anna, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-04-03", amountCents: 0 })).body.code).toBe("validation_failed");
  });

  it("can be reversed once; the charges they covered are open again", async () => {
    const [first] = await ok(anna, "GET", `/payments?tenancyId=${tenancy}`);
    expect((await call(anna, "POST", `/payments/${first.id}/reverse`, { bookingDate: "2026-03-01" })).body).toEqual({ code: "validation_failed", fields: ["bookingDate"] });

    const reversed = await ok(anna, "POST", `/payments/${first.id}/reverse`, { bookingDate: "2026-03-10" });
    expect(reversed.reversed).toBe(true);
    const { journal_entry_id, reversal_entry_id } = await entryOf(first.id);
    const original = await linesOf(journal_entry_id);
    const reversal = await linesOf(reversal_entry_id!);
    expect(reversal.map((l) => [l.code, l.amount])).toEqual(original.map((l) => [l.code, String(-BigInt(l.amount))]));

    expect((await call(anna, "POST", `/payments/${first.id}/reverse`, { bookingDate: "2026-03-10" })).status).toBe(409);
    const balance = await ok(anna, "GET", `/tenancies/${tenancy}/balance`);
    // 1705.00 + 600.00 open again.
    expect(balance).toMatchObject({ paidCents: 10000, openCents: 230500, creditCents: 2000 });
  });

  it("are invisible to and unreachable for another organization", async () => {
    expect(await ok(ben, "GET", "/payments")).toEqual([]);
    const [payment] = await ok(anna, "GET", "/payments");
    expect((await call(ben, "POST", `/payments/${payment.id}/reverse`, { bookingDate: "2026-05-01" })).status).toBe(404);
    expect((await call(ben, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-05-01", amountCents: 100 })).status).toBe(404);
    expect((await call(ben, "GET", `/tenancies/${tenancy}/balance`)).status).toBe(404);
  });
});

describe("cancelling a charge", () => {
  it("is refused while a payment covers it and allowed once nothing does", async () => {
    const charges = await ok(anna, "GET", `/charges?tenancyId=${tenancy}&month=2026-04`);
    const heating = charges.find((c: { kind: string }) => c.kind === "heating_cost_advance");
    const base = charges.find((c: { kind: string }) => c.kind === "base_rent");
    expect((await call(anna, "POST", `/charges/${heating.id}/cancel`)).status).toBe(409);

    const cancelled = await ok(anna, "POST", `/charges/${base.id}/cancel`);
    expect(cancelled).toMatchObject({ cancelled: true, openCents: 0 });
    expect((await call(anna, "POST", `/charges/${base.id}/cancel`)).status).toBe(409);
    expect((await call(ben, "POST", `/charges/${heating.id}/cancel`)).status).toBe(404);

    // A cancelled charge receives no money, not even through automatic allocation.
    const refused = await call(anna, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-04-05", amountCents: 100, allocations: [{ chargeId: base.id, amountCents: 100 }] });
    expect(refused.body.code).toBe("allocation_exceeds_open_amount");
    const auto = await ok(anna, "POST", "/payments", { tenancyId: tenancy, receivedOn: "2026-04-05", amountCents: 1_000_000 });
    expect(auto.allocations.some((a: { chargeId: string }) => a.chargeId === base.id)).toBe(false);
    // Open before: 2305.00 minus the cancelled 760.00 = 1545.00; the rest is credit.
    expect(auto.unallocatedCents).toBe(1_000_000 - 154500);
    expect(await ok(anna, "GET", `/charges?tenancyId=${tenancy}&status=open`)).toEqual([]);
  });
});

describe("database guards", () => {
  it("refuse to change or delete allocations and to over-allocate a charge", async () => {
    const [allocation] = await api.sql<{ payment_id: string; charge_id: string; tenant_id: string }>("SELECT payment_id, charge_id, tenant_id FROM payment_allocation LIMIT 1");
    const asApp = async (sql: string, params: unknown[]) => {
      await api.sql("BEGIN");
      try {
        await api.sql("SET LOCAL ROLE hv_app");
        await api.sql("SELECT set_config('app.tenant_id', $1, true)", [allocation!.tenant_id]);
        await api.sql(sql, params);
        await api.sql("COMMIT");
        return "ok";
      } catch (err) {
        await api.sql("ROLLBACK");
        return (err as { code?: string }).code;
      }
    };
    expect(await asApp("DELETE FROM payment_allocation WHERE payment_id = $1", [allocation!.payment_id])).toBe("42501");
    expect(await asApp("UPDATE payment_allocation SET amount_cents = 1 WHERE payment_id = $1", [allocation!.payment_id])).toBe("42501");
    // The amount may be corrected, but never below what payments cover (checked at commit).
    expect(await asApp("UPDATE rent_charge SET amount_cents = 1 WHERE id = $1", [allocation!.charge_id])).toBe("23514");
    expect(await asApp("UPDATE rent_charge SET kind = 'base_rent' WHERE id = $1", [allocation!.charge_id])).toBe("42501");
    expect(await asApp("DELETE FROM payment WHERE id = $1", [allocation!.payment_id])).toBe("42501");
  });
});

describe("unit usage and proration", () => {
  let garageTenancy: string;
  let garageUnit: string;

  beforeAll(async () => {
    const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 7", postalCode: "12345", city: "Sampletown" });
    const garage = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Garage 1", usage: "garage" });
    expect(garage.usage).toBe("garage");
    garageUnit = garage.id;
    const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Driver" });
    // Moves in on 16 January 2026, 1/30 per day: 80.00 base rent.
    const created = await ok(anna, "POST", "/tenancies", {
      unitId: garage.id,
      startDate: "2026-01-16",
      proration: "thirty_days",
      personIds: [person.id],
      baseRentCents: 8000,
    });
    expect(created.proration).toBe("thirty_days");
    garageTenancy = created.id;
  });

  it("charges a partial month with 1/30 per day when the contract says so", async () => {
    // January 16th–31st → days 16–30 = 15 of 30: 8 000 × 15 / 30 = 4 000 (by calendar days it would be 16/31: 4 129)
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });
    const january = await ok(anna, "GET", `/charges?month=2026-01&tenancyId=${garageTenancy}`);
    expect(january.map((c: { kind: string; amountCents: number }) => [c.kind, c.amountCents])).toEqual([["base_rent", 4000]]);
  });

  it("books the base rent of a garage to 410690", async () => {
    const payment = await ok(anna, "POST", "/payments", { tenancyId: garageTenancy, receivedOn: "2026-01-20", amountCents: 4000 });
    const lines = await linesOf((await entryOf(payment.id)).journal_entry_id);
    expect(lines.map((l) => [l.code, l.amount])).toEqual([
      ["180000", "4000"],
      ["410690", "-4000"],
    ]);
  });

  it("rejects an unknown usage or proration", async () => {
    expect((await call(anna, "PATCH", `/units/${garageUnit}`, { label: "Garage 1", usage: "castle" })).body).toEqual({ code: "validation_failed", fields: ["usage"] });
    const tenancyBody = { unitId: garageUnit, startDate: "2027-01-01", proration: "weekly", personIds: [], baseRentCents: 1 };
    expect((await call(anna, "POST", "/tenancies", tenancyBody)).body.fields).toContain("proration");
  });
});

describe("charge corrections", () => {
  // Expected values are calculated by hand in the comments.
  let t: string;
  const charges = async () =>
    (await ok(anna, "GET", `/charges?tenancyId=${t}`)).map((c: { month: string; kind: string; amountCents: number; openCents: number; cancelled: boolean }) =>
      [c.month, c.kind, c.amountCents, c.openCents, c.cancelled],
    );
  const balanceOf = () => ok(anna, "GET", `/tenancies/${t}/balance`);

  beforeAll(async () => {
    const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 9", postalCode: "12345", city: "Sampletown" });
    const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Upper floor" });
    const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Changer" });
    // From 1 January 2026: 500.00 base rent, 100.00 operating cost advance.
    t = (await ok(anna, "POST", "/tenancies", { unitId: unit.id, startDate: "2026-01-01", personIds: [person.id], baseRentCents: 50000, operatingCostAdvanceCents: 10000 })).id;
    for (const month of ["2026-01", "2026-02", "2026-03"]) await ok(anna, "POST", "/charges/generate", { month });
    // 1200.00 covers January and February in full.
    await ok(anna, "POST", "/payments", { tenancyId: t, receivedOn: "2026-02-01", amountCents: 120000 });
  });

  it("raise charges already created when the rent rises retroactively", async () => {
    // Base rent 550.00 from 1 February: February and March base rent become 550.00; February has 50.00 open.
    await ok(anna, "PUT", `/tenancies/${t}/rent`, { kind: "base_rent", amountCents: 55000, validFrom: "2026-02-01" });
    expect(await charges()).toEqual([
      ["2026-01", "base_rent", 50000, 0, false],
      ["2026-01", "operating_cost_advance", 10000, 0, false],
      ["2026-02", "base_rent", 55000, 5000, false],
      ["2026-02", "operating_cost_advance", 10000, 0, false],
      ["2026-03", "base_rent", 55000, 55000, false],
      ["2026-03", "operating_cost_advance", 10000, 10000, false],
    ]);
  });

  it("lower a paid charge, release the excess to credit and apply it to what is open", async () => {
    // January base rent corrected to 450.00: 50.00 of the payment is released and covers the 50.00 open in February.
    await ok(anna, "PUT", `/tenancies/${t}/rent`, { kind: "base_rent", amountCents: 45000, validFrom: "2026-01-01" });
    expect((await charges()).slice(0, 3)).toEqual([
      ["2026-01", "base_rent", 45000, 0, false],
      ["2026-01", "operating_cost_advance", 10000, 0, false],
      ["2026-02", "base_rent", 55000, 0, false],
    ]);
    expect(await balanceOf()).toMatchObject({ openCents: 65000, creditCents: 0 });
    const released = await api.sql<{ code: string; amount: string }>(
      `SELECT a.code, l.amount_cents::text AS amount FROM journal_line l JOIN account a ON a.id = l.account_id
       JOIN journal_entry e ON e.id = l.entry_id WHERE e.description = 'tenant_credit_released' ORDER BY a.code`,
    );
    expect(released.map((l) => [l.code, l.amount])).toEqual([
      ["350000", "-5000"],
      ["410500", "5000"],
    ]);
  });

  it("cancel charges after an earlier end and prorate the last month", async () => {
    // Ends 14 February: February is 14 of 28 days, half of each amount: 275.00 and 50.00.
    // Paid on February: 550.00 + 100.00, so 275.00 + 50.00 = 325.00 become credit; March is cancelled.
    await ok(anna, "POST", `/tenancies/${t}/end`, { endDate: "2026-02-14" });
    expect((await charges()).slice(2)).toEqual([
      ["2026-02", "base_rent", 27500, 0, false],
      ["2026-02", "operating_cost_advance", 5000, 0, false],
      ["2026-03", "base_rent", 55000, 0, true],
      ["2026-03", "operating_cost_advance", 10000, 0, true],
    ]);
    expect(await balanceOf()).toMatchObject({ openCents: 0, creditCents: 32500 });
  });

  it("bring a cancelled month back when it is owed again", async () => {
    // Extended to 31 March with base rent 550.00 from 15 February (the advance ended on 14 February):
    // February base rent 550.00 again (27.50 open), March base rent 550.00. Credit 325.00 covers 275.00 of February
    // and 50.00 of March: open 500.00 in March.
    await ok(anna, "POST", `/tenancies/${t}/end`, { endDate: "2026-03-31" });
    await ok(anna, "PUT", `/tenancies/${t}/rent`, { kind: "base_rent", amountCents: 55000, validFrom: "2026-02-15" });
    expect((await charges()).slice(2)).toEqual([
      ["2026-02", "base_rent", 55000, 0, false],
      ["2026-02", "operating_cost_advance", 5000, 0, false],
      ["2026-03", "base_rent", 55000, 50000, false],
      ["2026-03", "operating_cost_advance", 10000, 0, true],
    ]);
    expect(await balanceOf()).toMatchObject({ openCents: 50000, creditCents: 0 });
  });

  it("follow a change of the proration method", async () => {
    // A tenancy from 16 January, 1/30 per day: January base rent 400.00 × 15/30 = 200.00.
    // Switched to calendar days: 400.00 × 16/31 = 206.45.
    const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 11", postalCode: "12345", city: "Sampletown" });
    const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Attic" });
    const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Switcher" });
    const other = (await ok(anna, "POST", "/tenancies", { unitId: unit.id, startDate: "2026-01-16", proration: "thirty_days", personIds: [person.id], baseRentCents: 40000 })).id;
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });
    const january = async () => (await ok(anna, "GET", `/charges?tenancyId=${other}&month=2026-01`)).map((c: { amountCents: number }) => c.amountCents);
    expect(await january()).toEqual([20000]);
    expect((await ok(anna, "PUT", `/tenancies/${other}/proration`, { proration: "calendar_days" })).proration).toBe("calendar_days");
    expect(await january()).toEqual([20645]);
    expect((await call(anna, "PUT", `/tenancies/${other}/proration`, { proration: "weekly" })).body).toEqual({ code: "validation_failed", fields: ["proration"] });
    expect((await call(ben, "PUT", `/tenancies/${other}/proration`, { proration: "thirty_days" })).status).toBe(404);
  });
});

describe("due dates (§ 556b BGB)", () => {
  it("follow the holidays of the building's state and change with it", async () => {
    // January 2027: Fri 1 holiday, Mon 4 = 1, Tue 5 = 2, Wed 6 Epiphany in BY, Thu 7 = 3.
    // In NW Epiphany is no holiday: Wed 6 = 3.
    const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 13", postalCode: "12345", city: "Sampletown", state: "BY" });
    const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Ground floor" });
    const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Bavarian" });
    const t = (await ok(anna, "POST", "/tenancies", { unitId: unit.id, startDate: "2026-12-01", personIds: [person.id], baseRentCents: 50000 })).id;
    await ok(anna, "POST", "/charges/generate", { month: "2027-01" });
    const due = async () => (await ok(anna, "GET", `/charges?tenancyId=${t}&month=2027-01`)).map((c: { dueDate: string }) => c.dueDate);
    expect(await due()).toEqual(["2027-01-07"]);
    await ok(anna, "PATCH", `/buildings/${building.id}`, { street: "Linden Street 13", postalCode: "12345", city: "Sampletown", state: "NW" });
    expect(await due()).toEqual(["2027-01-06"]);
  });
});

describe("payment reminders", () => {
  it("records dunning levels 1 to 3 with overdue snapshots, enforces tenant isolation, and deletes reminders", async () => {
    const building = await ok(anna, "POST", `/properties/${property}/buildings`, {
      street: "Linden Street 15",
      postalCode: "12345",
      city: "Sampletown",
      state: "NW",
    });
    const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "First floor" });
    const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Overdue" });
    const t = (
      await ok(anna, "POST", "/tenancies", {
        unitId: unit.id,
        startDate: "2026-01-01",
        personIds: [person.id],
        baseRentCents: 60000,
        operatingCostAdvanceCents: 10000,
      })
    ).id;
    await ok(anna, "POST", "/charges/generate", { month: "2026-01" });

    // No charge is overdue yet on 2026-01-02; payUntil before issuedOn is rejected.
    expect((await call(anna, "POST", `/tenancies/${t}/reminders`, { level: 1, issuedOn: "2026-01-02", payUntil: "2026-01-16", feeCents: 0 })).status).toBe(409);
    expect((await call(anna, "POST", `/tenancies/${t}/reminders`, { level: 1, issuedOn: "2026-02-01", payUntil: "2026-01-31", feeCents: 0 })).body).toEqual({
      code: "validation_failed",
      fields: ["payUntil"],
    });

    const r1 = await ok(anna, "POST", `/tenancies/${t}/reminders`, { level: 1, issuedOn: "2026-02-01", payUntil: "2026-02-15", feeCents: 0 });
    const r2 = await ok(anna, "POST", `/tenancies/${t}/reminders`, {
      level: 2,
      issuedOn: "2026-02-16",
      payUntil: "2026-03-02",
      feeCents: 500,
      note: "Second notice",
    });
    const r3 = await ok(anna, "POST", `/tenancies/${t}/reminders`, { level: 3, issuedOn: "2026-03-03", payUntil: "2026-03-17", feeCents: 1000 });

    expect(r1).toMatchObject({ tenancyId: t, level: 1, totalOpenCents: 70000, feeCents: 0, note: null });
    expect(r1.items).toHaveLength(2);
    expect(r2).toMatchObject({ tenancyId: t, level: 2, totalOpenCents: 70000, feeCents: 500, note: "Second notice" });
    expect(r3).toMatchObject({ tenancyId: t, level: 3, totalOpenCents: 70000, feeCents: 1000 });

    const list = await ok(anna, "GET", `/tenancies/${t}/reminders`);
    expect(list.map((r: { level: number }) => r.level)).toEqual([3, 2, 1]);
    expect(await ok(anna, "GET", `/reminders/${r2.id}`)).toEqual(r2);

    // Tenant isolation.
    expect((await call(ben, "GET", `/tenancies/${t}/reminders`)).status).toBe(404);
    expect((await call(ben, "GET", `/reminders/${r2.id}`)).status).toBe(404);
    expect((await call(ben, "DELETE", `/reminders/${r2.id}`)).status).toBe(404);

    // Deletion.
    expect((await call(anna, "DELETE", `/reminders/${r2.id}`)).status).toBe(204);
    expect((await call(anna, "GET", `/reminders/${r2.id}`)).status).toBe(404);
  });
});
