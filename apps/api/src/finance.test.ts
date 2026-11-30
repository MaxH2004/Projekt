import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "./test-support.js";

// Invented data. The IBANs are published sample IBANs, no real accounts.
const OWN_IBAN = "DE89370400440532013000";
const TENANT_IBAN = "DE02120300000000202051";

let api: TestApp;
let anna: string;
let ben: string;
let tenancy: string;
let property: string;
let bankAccount: string;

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

const camt = (iban: string, entries: { ref: string; date: string; amount: string; credit: boolean; iban?: string; text?: string }[], padding = "") =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt>
  <GrpHdr><MsgId>1</MsgId></GrpHdr><Stmt><Id>1</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>${padding}
  ${entries
    .map(
      (e) => `<Ntry><Amt Ccy="EUR">${e.amount}</Amt><CdtDbtInd>${e.credit ? "CRDT" : "DBIT"}</CdtDbtInd><Sts>BOOK</Sts>
      <BookgDt><Dt>${e.date}</Dt></BookgDt><AcctSvcrRef>${e.ref}</AcctSvcrRef>
      <NtryDtls><TxDtls><RltdPties><${e.credit ? "Dbtr" : "Cdtr"}><Nm>Someone</Nm></${e.credit ? "Dbtr" : "Cdtr"}>
      ${e.iban ? `<${e.credit ? "Dbtr" : "Cdtr"}Acct><Id><IBAN>${e.iban}</IBAN></Id></${e.credit ? "Dbtr" : "Cdtr"}Acct>` : ""}</RltdPties>
      <RmtInf><Ustrd>${e.text ?? ""}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
    )
    .join("")}</Stmt></BkToCstmrStmt></Document>`;

const charges = async (open = false) =>
  (await ok(anna, "GET", `/rent-charges?tenancyId=${tenancy}${open ? "&open=true" : ""}`)).map(
    (c: { month: string; kind: string; amountCents: number; openCents: number }) => [c.month, c.kind, c.amountCents, c.openCents],
  );

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));
  property = (await ok(anna, "POST", "/properties", { name: "Linden Street 5" })).id;
  const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 5", postalCode: "12345", city: "Sampletown" });
  const unit = await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Ground floor" });
  const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Musterfrau" });
  tenancy = (
    await ok(anna, "POST", "/tenancies", {
      unitId: unit.id,
      startDate: "2026-01-16",
      personIds: [person.id],
      baseRentCents: 80_000,
      operatingCostAdvanceCents: 15_000,
    })
  ).id;
  await ok(anna, "PUT", `/tenancies/${tenancy}/rent`, { kind: "base_rent", amountCents: 90_000, validFrom: "2026-03-01" });
});

afterAll(() => api.close());

describe("rent charges", () => {
  it("requires a session", async () => {
    for (const [method, path] of [
      ["GET", "/rent-charges"],
      ["POST", "/rent-charges/generate"],
      ["GET", "/bank-accounts"],
      ["GET", "/bank-transactions"],
    ] as const) {
      expect((await api.request(method, path, { body: method === "POST" ? {} : undefined })).status, path).toBe(401);
    }
  });

  it("charges a partial first month by days and only once", async () => {
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2026-01" })).toEqual({ created: 2 });
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2026-01" })).toEqual({ created: 0 });
    // January: 16 of 31 days. 80 000 × 16 / 31 = 41 290.32 → 41 290; 15 000 × 16 / 31 = 7 741.94 → 7 742
    expect(await charges()).toEqual([
      ["2026-01", "base_rent", 41_290, 41_290],
      ["2026-01", "operating_cost_advance", 7_742, 7_742],
    ]);
  });

  it("charges a full month and nothing for a month before the tenancy", async () => {
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2026-02" })).toEqual({ created: 2 });
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2025-12" })).toEqual({ created: 0 });
    expect((await charges()).slice(2)).toEqual([
      ["2026-02", "base_rent", 80_000, 80_000],
      ["2026-02", "operating_cost_advance", 15_000, 15_000],
    ]);
  });

  it("validates the month and hides other tenants' tenancies", async () => {
    expect((await call(anna, "POST", "/rent-charges/generate", { month: "2026-13" })).body).toEqual({ code: "validation_failed", fields: ["month"] });
    expect((await call(ben, "GET", `/rent-charges?tenancyId=${tenancy}`)).status).toBe(404);
    expect((await call(ben, "GET", "/rent-charges")).body).toEqual([]);
  });
});

describe("bank accounts and import", () => {
  it("registers an account by IBAN", async () => {
    const account = await ok(anna, "POST", "/bank-accounts", { name: "Rent account", iban: "de89 3704 0044 0532 0130 00" });
    expect(account).toEqual({ id: account.id, name: "Rent account", iban: OWN_IBAN });
    bankAccount = account.id;
    expect((await call(anna, "POST", "/bank-accounts", { name: "Again", iban: OWN_IBAN })).body.code).toBe("conflict");
    expect((await call(anna, "POST", "/bank-accounts", { name: "Typo", iban: "DE89370400440532013001" })).body).toEqual({
      code: "validation_failed",
      fields: ["iban"],
    });
    expect(await ok(ben, "GET", "/bank-accounts")).toEqual([]);
  });

  it("imports a statement once", async () => {
    const content = camt(OWN_IBAN, [
      { ref: "A", date: "2026-02-03", amount: "1000.00", credit: true, iban: TENANT_IBAN, text: "Rent February" },
      { ref: "B", date: "2026-02-04", amount: "42.00", credit: false },
    ]);
    expect(await ok(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content })).toEqual({ imported: 2, skipped: 0 });
    expect(await ok(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content })).toEqual({ imported: 0, skipped: 2 });
    const list = await ok(anna, "GET", "/bank-transactions?status=unassigned");
    expect(list.map((t: { amountCents: number; suggestedTenancyId: string | null }) => [t.amountCents, t.suggestedTenancyId])).toEqual([
      [-4_200, null],
      [100_000, null],
    ]);
  });

  it("rejects a statement of another account, an unreadable file and other tenants", async () => {
    const other = camt(TENANT_IBAN, []);
    expect((await call(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content: other })).body.code).toBe("bank_account_mismatch");
    expect((await call(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content: "<x>" })).body.code).toBe("invalid_bank_file");
    expect((await call(ben, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content: other })).status).toBe(404);
    expect(await ok(ben, "GET", "/bank-transactions")).toEqual([]);
  });

  it("accepts a statement larger than the default body limit", async () => {
    const content = camt(OWN_IBAN, [{ ref: "BIG", date: "2026-02-05", amount: "1.00", credit: false }], `<!--${"x".repeat(500_000)}-->`);
    expect(await ok(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content })).toEqual({ imported: 1, skipped: 0 });
  });
});

describe("assigning payments", () => {
  const byAmount = async (amountCents: number) =>
    (await ok(anna, "GET", "/bank-transactions")).find((t: { amountCents: number }) => t.amountCents === amountCents);

  it("refuses outgoing transactions", async () => {
    const outgoing = await byAmount(-4_200);
    expect((await call(anna, "POST", `/bank-transactions/${outgoing.id}/assign`, { tenancyId: tenancy })).body.code).toBe("transaction_not_assignable");
  });

  it("pays the oldest month first and posts the payment", async () => {
    const payment = await byAmount(100_000);
    const result = await ok(anna, "POST", `/bank-transactions/${payment.id}/assign`, { tenancyId: tenancy });
    // January in full: 41 290 + 7 742 = 49 032. Rest 50 968 for February, split 80 000 : 15 000:
    // 42 920.42 and 8 047.58 → 42 920 and 8 048 (the larger remainder gets the last cent).
    expect(result.allocations.map((a: { amountCents: number }) => a.amountCents)).toEqual([41_290, 7_742, 42_920, 8_048]);
    expect(await charges(true)).toEqual([
      ["2026-02", "base_rent", 80_000, 37_080],
      ["2026-02", "operating_cost_advance", 15_000, 6_952],
    ]);

    const lines = await api.sql(
      `SELECT a.code, l.amount_cents::int AS amount, l.property_id, e.booking_date::text AS date, e.description
       FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
       WHERE l.entry_id = $1 ORDER BY a.code`,
      [result.journalEntryId],
    );
    // Base rent 41 290 + 42 920 = 84 210; advances 7 742 + 8 048 = 15 790
    expect(lines).toEqual([
      { code: "180000", amount: 100_000, property_id: property, date: "2026-02-03", description: "Rent February" },
      { code: "410500", amount: -84_210, property_id: property, date: "2026-02-03", description: "Rent February" },
      { code: "410800", amount: -15_790, property_id: property, date: "2026-02-03", description: "Rent February" },
    ]);
    expect((await byAmount(100_000)).tenancyId).toBe(tenancy);
  });

  it("assigns a transaction only once", async () => {
    const payment = await byAmount(100_000);
    expect((await call(anna, "POST", `/bank-transactions/${payment.id}/assign`, { tenancyId: tenancy })).body.code).toBe("transaction_not_assignable");
  });

  it("suggests the tenancy for the same IBAN and refuses more than is open", async () => {
    const content = camt(OWN_IBAN, [{ ref: "C", date: "2026-03-02", amount: "2000.00", credit: true, iban: TENANT_IBAN }]);
    await ok(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content });
    const payment = await byAmount(200_000);
    expect(payment.suggestedTenancyId).toBe(tenancy);
    // Open: 44 032 (February) — less than 200 000
    expect((await call(anna, "POST", `/bank-transactions/${payment.id}/assign`, { tenancyId: tenancy })).body.code).toBe("payment_exceeds_open_items");

    await ok(anna, "POST", "/rent-charges/generate", { month: "2026-03" });
    await ok(anna, "POST", "/rent-charges/generate", { month: "2026-04" });
    // Open: 44 032 + 105 000 + 105 000 = 254 032. February and March in full (149 032), 50 968 for April,
    // split 90 000 : 15 000: 43 686.86 and 7 281.14 → 43 687 and 7 281
    const result = await ok(anna, "POST", `/bank-transactions/${payment.id}/assign`, { tenancyId: tenancy });
    expect(result.allocations.map((a: { amountCents: number }) => a.amountCents)).toEqual([37_080, 6_952, 90_000, 15_000, 43_687, 7_281]);
  });

  it("keeps tenants apart", async () => {
    const own = await ok(ben, "POST", "/bank-accounts", { name: "Ben", iban: "GB82WEST12345698765432" });
    await ok(ben, "POST", `/bank-accounts/${own.id}/imports`, {
      format: "camt053",
      content: camt("GB82WEST12345698765432", [{ ref: "D", date: "2026-03-02", amount: "10.00", credit: true }]),
    });
    const [bensTx] = await ok(ben, "GET", "/bank-transactions");
    expect((await call(ben, "POST", `/bank-transactions/${bensTx.id}/assign`, { tenancyId: tenancy })).status).toBe(404);
    const annasTx = await byAmount(-4_200);
    expect((await call(ben, "POST", `/bank-transactions/${annasTx.id}/assign`, { tenancyId: tenancy })).status).toBe(404);
  });
});

describe("database guarantees", () => {
  it("refuses to pay a charge more than its amount", async () => {
    const [charge] = await api.sql("SELECT id, tenant_id FROM rent_charge WHERE month = '2026-01-01' AND kind = 'base_rent'");
    const [tx] = await api.sql("SELECT id FROM bank_transaction WHERE amount_cents = 200000");
    await expect(
      api.sql("INSERT INTO payment_allocation (tenant_id, bank_transaction_id, rent_charge_id, amount_cents) VALUES ($1, $2, $3, 1)", [
        charge!.tenant_id,
        tx!.id,
        charge!.id,
      ]),
    ).rejects.toThrow(/paid more than its amount|allocated more than its amount/);
  });

  it("freezes charges, allocations and posted transactions", async () => {
    await expect(api.sql("UPDATE rent_charge SET amount_cents = 1")).rejects.toThrow(/immutable/);
    await expect(api.sql("DELETE FROM payment_allocation")).rejects.toThrow(/immutable/);
    await expect(api.sql("UPDATE bank_transaction SET remittance_info = 'x' WHERE tenancy_id IS NOT NULL")).rejects.toThrow(/cannot be changed/);
    await expect(api.sql("DELETE FROM bank_transaction WHERE tenancy_id IS NOT NULL")).rejects.toThrow(/is posted/);
  });
});
