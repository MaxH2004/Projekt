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

let unit: string;

const items = async (open = false) =>
  (await ok(anna, "GET", `/rent-items?tenancyId=${tenancy}${open ? "&open=true" : ""}`)).map(
    (i: { month: string; kind: string; owedCents: number; paidCents: number }) => [i.month, i.kind, i.owedCents, i.paidCents],
  );
const balance = async () => ok(anna, "GET", `/tenancies/${tenancy}/balance`);
const entryLines = (entryId: string) =>
  api.sql(
    `SELECT a.code, l.amount_cents::int AS amount, e.booking_date::text AS date
     FROM journal_line l JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
     WHERE l.entry_id = $1 ORDER BY a.code`,
    [entryId],
  );
const byAmount = async (amountCents: number) =>
  (await ok(anna, "GET", "/bank-transactions")).find((t: { amountCents: number }) => t.amountCents === amountCents);
const importEntries = (entries: Parameters<typeof camt>[1]) =>
  ok(anna, "POST", `/bank-accounts/${bankAccount}/imports`, { format: "camt053", content: camt(OWN_IBAN, entries) });

beforeAll(async () => {
  api = await createTestApp();
  anna = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "anna@example.com", password, organizationName: "Anna" } }));
  ben = sessionCookie(await api.request("POST", "/auth/register", { body: { email: "ben@example.com", password, organizationName: "Ben" } }));
  property = (await ok(anna, "POST", "/properties", { name: "Linden Street 5" })).id;
  const building = await ok(anna, "POST", `/properties/${property}/buildings`, { street: "Linden Street 5", postalCode: "12345", city: "Sampletown" });
  unit = (await ok(anna, "POST", `/buildings/${building.id}/units`, { label: "Ground floor" })).id;
  const person = await ok(anna, "POST", "/persons", { kind: "natural", familyName: "Musterfrau" });
  const created = await ok(anna, "POST", "/tenancies", {
    unitId: unit,
    startDate: "2026-01-16",
    personIds: [person.id],
    baseRentCents: 80_000,
    operatingCostAdvanceCents: 15_000,
  });
  expect(created.proration).toBe("calendar_days");
  tenancy = created.id;
  await ok(anna, "PUT", `/tenancies/${tenancy}/rent`, { kind: "base_rent", amountCents: 90_000, validFrom: "2026-03-01" });
});

afterAll(() => api.close());

describe("rent charges", () => {
  it("requires a session", async () => {
    for (const [method, path] of [
      ["GET", "/rent-items"],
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
    expect(await items()).toEqual([
      ["2026-01", "base_rent", 41_290, 0],
      ["2026-01", "operating_cost_advance", 7_742, 0],
    ]);
  });

  it("charges a full month and nothing for a month before the tenancy", async () => {
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2026-02" })).toEqual({ created: 2 });
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2025-12" })).toEqual({ created: 0 });
    expect((await items()).slice(2)).toEqual([
      ["2026-02", "base_rent", 80_000, 0],
      ["2026-02", "operating_cost_advance", 15_000, 0],
    ]);
  });

  it("validates the month and hides other tenants' tenancies", async () => {
    expect((await call(anna, "POST", "/rent-charges/generate", { month: "2026-13" })).body).toEqual({ code: "validation_failed", fields: ["month"] });
    expect((await call(ben, "GET", `/rent-items?tenancyId=${tenancy}`)).status).toBe(404);
    expect((await call(ben, "GET", `/tenancies/${tenancy}/balance`)).status).toBe(404);
    expect((await call(ben, "GET", "/rent-items")).body).toEqual([]);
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

  it("imports a statement once and keeps the file", async () => {
    const entries = [
      { ref: "A", date: "2026-02-03", amount: "1000.00", credit: true, iban: TENANT_IBAN, text: "Rent February" },
      { ref: "B", date: "2026-02-04", amount: "42.00", credit: false, text: "Water" },
    ];
    expect(await importEntries(entries)).toEqual({ imported: 2, skipped: 0 });
    expect(await importEntries(entries)).toEqual({ imported: 0, skipped: 2 });
    expect(await api.sql("SELECT count(*)::int AS n FROM bank_statement_file")).toEqual([{ n: 1 }]);
    const list = await ok(anna, "GET", "/bank-transactions?status=unassigned");
    expect(list.map((t: { amountCents: number; assignment: unknown; suggestedTenancyId: string | null }) => [t.amountCents, t.assignment, t.suggestedTenancyId])).toEqual([
      [-4_200, null, null],
      [100_000, null, null],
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

describe("pickers", () => {
  it("lists the chart of accounts and all units", async () => {
    const accounts = await ok(anna, "GET", "/accounts");
    expect(accounts.find((a: { code: string }) => a.code === "180000")).toEqual({ code: "180000", name: "Bank", type: "asset" });
    expect(await ok(anna, "GET", "/units")).toEqual([expect.objectContaining({ id: unit, propertyId: property, usage: "apartment" })]);
    expect(await ok(ben, "GET", "/units")).toEqual([]);
  });
});

describe("posting other transactions", () => {
  it("posts an expense to an account with a property as cost centre", async () => {
    const water = await byAmount(-4_200);
    // Outgoing to a tenancy would be a refund, and there is no credit yet.
    expect((await call(anna, "POST", `/bank-transactions/${water.id}/assign`, { tenancyId: tenancy })).body.code).toBe("refund_exceeds_credit");
    expect((await call(anna, "POST", `/bank-transactions/${water.id}/post`, { accountCode: "350000" })).body.code).toBe("account_not_postable");
    expect((await call(anna, "POST", `/bank-transactions/${water.id}/post`, { accountCode: "180000" })).body.code).toBe("account_not_postable");
    expect((await call(anna, "POST", `/bank-transactions/${water.id}/post`, { accountCode: "999999" })).body.code).toBe("account_not_postable");
    const posted = await ok(anna, "POST", `/bank-transactions/${water.id}/post`, { accountCode: "632800", propertyId: property });
    expect(await entryLines(posted.journalEntryId)).toEqual([
      { code: "180000", amount: -4_200, date: "2026-02-04" },
      { code: "632800", amount: 4_200, date: "2026-02-04" },
    ]);
    expect((await byAmount(-4_200)).assignment).toMatchObject({ accountCode: "632800", propertyId: property, tenancyId: null });
    expect((await call(anna, "POST", `/bank-transactions/${water.id}/post`, { accountCode: "632800" })).body.code).toBe("transaction_not_assignable");
  });
});

describe("rent payments", () => {
  let paymentA: string;
  let paymentC: string;

  it("pays the oldest month first and posts the payment", async () => {
    paymentA = (await byAmount(100_000)).id;
    const result = await ok(anna, "POST", `/bank-transactions/${paymentA}/assign`, { tenancyId: tenancy });
    // January in full: 41 290 + 7 742 = 49 032. Rest 50 968 for February, split 80 000 : 15 000:
    // 42 920.42 and 8 047.58 → 42 920 and 8 048 (the larger remainder gets the last cent).
    expect(result.allocations.map((a: { amountCents: number }) => a.amountCents)).toEqual([41_290, 7_742, 42_920, 8_048]);
    expect(result.creditCents).toBe(0);
    // Base rent 41 290 + 42 920 = 84 210; advances 7 742 + 8 048 = 15 790
    expect(await entryLines(result.journalEntryId)).toEqual([
      { code: "180000", amount: 100_000, date: "2026-02-03" },
      { code: "410500", amount: -84_210, date: "2026-02-03" },
      { code: "410800", amount: -15_790, date: "2026-02-03" },
    ]);
    expect((await call(anna, "POST", `/bank-transactions/${paymentA}/assign`, { tenancyId: tenancy })).body.code).toBe("transaction_not_assignable");
  });

  it("keeps an overpayment as credit on 350000 and suggests the tenancy by IBAN", async () => {
    await importEntries([{ ref: "C", date: "2026-03-02", amount: "2000.00", credit: true, iban: TENANT_IBAN, text: "Rent" }]);
    const c = await byAmount(200_000);
    expect(c.suggestedTenancyId).toBe(tenancy);
    paymentC = c.id;
    const result = await ok(anna, "POST", `/bank-transactions/${paymentC}/assign`, { tenancyId: tenancy });
    // Open in February: 37 080 + 6 952 = 44 032; credit 200 000 − 44 032 = 155 968
    expect(result.creditCents).toBe(155_968);
    expect(await entryLines(result.journalEntryId)).toEqual([
      { code: "180000", amount: 200_000, date: "2026-03-02" },
      { code: "350000", amount: -155_968, date: "2026-03-02" },
      { code: "410500", amount: -37_080, date: "2026-03-02" },
      { code: "410800", amount: -6_952, date: "2026-03-02" },
    ]);
    expect(await balance()).toEqual({ tenancyId: tenancy, owedCents: 144_032, paidCents: 144_032, openCents: 0, creditCents: 155_968 });
  });

  it("applies credit to new charges, booked with the payment's date", async () => {
    // March: 90 000 + 15 000 = 105 000, covered by credit; 155 968 − 105 000 = 50 968 left
    await ok(anna, "POST", "/rent-charges/generate", { month: "2026-03" });
    expect(await items(true)).toEqual([]);
    expect((await balance()).creditCents).toBe(50_968);
    const lines = await api.sql(
      `SELECT a.code, l.amount_cents::int AS amount, e.booking_date::text AS date FROM journal_line l
       JOIN account a ON a.id = l.account_id JOIN journal_entry e ON e.id = l.entry_id
       WHERE e.id = (SELECT journal_entry_id FROM payment_allocation WHERE month = '2026-03-01' ORDER BY created_at DESC LIMIT 1)
       ORDER BY a.code`,
    );
    expect(lines).toEqual([
      { code: "350000", amount: 105_000, date: "2026-03-02" },
      { code: "410500", amount: -90_000, date: "2026-03-02" },
      { code: "410800", amount: -15_000, date: "2026-03-02" },
    ]);
  });

  it("corrects charges after a rent change and releases the overpaid part as credit", async () => {
    // Base rent from 1 March corrected to 85 000: correction −5 000, released back to credit: 50 968 + 5 000 = 55 968
    await ok(anna, "PUT", `/tenancies/${tenancy}/rent`, { kind: "base_rent", amountCents: 85_000, validFrom: "2026-03-01" });
    expect((await items()).filter((i: unknown[]) => i[0] === "2026-03")).toEqual([
      ["2026-03", "base_rent", 85_000, 85_000],
      ["2026-03", "operating_cost_advance", 15_000, 15_000],
    ]);
    expect((await balance()).creditCents).toBe(55_968);
    const [release] = await api.sql(
      `SELECT sum(l.amount_cents) FILTER (WHERE a.code = '410500')::int AS income, sum(l.amount_cents) FILTER (WHERE a.code = '350000')::int AS credit
       FROM journal_line l JOIN account a ON a.id = l.account_id
       WHERE l.entry_id = (SELECT journal_entry_id FROM payment_allocation WHERE amount_cents = -5000)`,
    );
    expect(release).toEqual({ income: 5_000, credit: -5_000 });
  });

  it("undoes an assignment and lets credit cover what became open", async () => {
    const assignment = (await byAmount(100_000)).assignment.id;
    const undone = await ok(anna, "POST", `/transaction-assignments/${assignment}/undo`);
    expect(undone.reversalEntryIds).toHaveLength(1);
    expect(await entryLines(undone.reversalEntryIds[0])).toEqual([
      { code: "180000", amount: -100_000, date: "2026-02-03" },
      { code: "410500", amount: 84_210, date: "2026-02-03" },
      { code: "410800", amount: 15_790, date: "2026-02-03" },
    ]);
    // Credit 55 968 now covers January (49 032) and 6 936 of February:
    // 6 936 × 42 920 / 50 968 = 5 840.85 and 6 936 × 8 048 / 50 968 = 1 095.21 → 5 841 and 1 095.
    // Open in February: base 80 000 − 37 080 − 5 841 = 37 079; advance 15 000 − 6 952 − 1 095 = 6 953.
    expect(await items(true)).toEqual([
      ["2026-02", "base_rent", 80_000, 42_921],
      ["2026-02", "operating_cost_advance", 15_000, 8_047],
    ]);
    expect(await balance()).toMatchObject({ openCents: 44_032, creditCents: 0 });
    expect((await byAmount(100_000)).assignment).toBeNull();
    expect((await call(anna, "POST", `/transaction-assignments/${assignment}/undo`)).body.code).toBe("assignment_already_undone");
  });

  it("follows the tenant's designation and books base rent by the unit's usage", async () => {
    expect(
      (await call(anna, "POST", `/bank-transactions/${paymentA}/assign`, {
        tenancyId: tenancy,
        designation: [{ month: "2026-02", kind: "operating_cost_advance", amountCents: 7_000 }],
      })).body.code,
    ).toBe("designation_exceeds_open_item");
    await importEntries([{ ref: "E", date: "2026-03-10", amount: "50.00", credit: true }]);
    const small = await byAmount(5_000);
    expect(
      (await call(anna, "POST", `/bank-transactions/${small.id}/assign`, {
        tenancyId: tenancy,
        designation: [{ month: "2026-02", kind: "base_rent", amountCents: 6_000 }],
      })).body.code,
    ).toBe("designation_exceeds_payment");

    await ok(anna, "PATCH", `/units/${unit}`, { label: "Garage 1", usage: "garage" });
    const result = await ok(anna, "POST", `/bank-transactions/${paymentA}/assign`, {
      tenancyId: tenancy,
      designation: [{ month: "2026-02", kind: "operating_cost_advance", amountCents: 6_953 }],
    });
    // Designated: 6 953 for the February advance; the rest 93 047 is credit and covers the February base rent (37 079):
    // credit left 93 047 − 37 079 = 55 968
    expect(result.allocations).toEqual([
      { month: "2026-02", kind: "base_rent", amountCents: 37_079 },
      { month: "2026-02", kind: "operating_cost_advance", amountCents: 6_953 },
    ]);
    expect(result.creditCents).toBe(55_968);
    expect(await entryLines(result.journalEntryId)).toEqual([
      { code: "180000", amount: 100_000, date: "2026-02-03" },
      { code: "350000", amount: -93_047, date: "2026-02-03" },
      { code: "410800", amount: -6_953, date: "2026-02-03" },
    ]);
    const [applied] = await api.sql(
      `SELECT a.code, l.amount_cents::int AS amount FROM journal_line l JOIN account a ON a.id = l.account_id
       WHERE l.entry_id = (SELECT journal_entry_id FROM payment_allocation WHERE amount_cents = 37079) AND a.code LIKE '41%'`,
    );
    expect(applied).toEqual({ code: "410690", amount: -37_079 });
  });

  it("corrects charges when the tenancy ends earlier", async () => {
    // Ends 15 March: 85 000 × 15 / 31 = 41 129.03 → 41 129; 15 000 × 15 / 31 = 7 258.06 → 7 258.
    // Received 300 000; owed 49 032 + 95 000 + 48 387 = 192 419; credit 107 581
    await ok(anna, "POST", `/tenancies/${tenancy}/end`, { endDate: "2026-03-15" });
    expect((await items()).filter((i: unknown[]) => i[0] === "2026-03")).toEqual([
      ["2026-03", "base_rent", 41_129, 41_129],
      ["2026-03", "operating_cost_advance", 7_258, 7_258],
    ]);
    expect(await balance()).toEqual({ tenancyId: tenancy, owedCents: 192_419, paidCents: 192_419, openCents: 0, creditCents: 107_581 });
    expect(await ok(anna, "POST", "/rent-charges/generate", { month: "2026-04" })).toEqual({ created: 0 });
  });

  it("pays credit back to the tenant and undoes the refund", async () => {
    // Credit 107 581. A refund of 2 000.00 is too much; 1 000.00 leaves 7 581.
    await importEntries([
      { ref: "R1", date: "2026-04-10", amount: "2000.00", credit: false, iban: TENANT_IBAN, text: "Refund" },
      { ref: "R2", date: "2026-04-11", amount: "1000.00", credit: false, iban: TENANT_IBAN, text: "Refund credit" },
    ]);
    const tooMuch = await byAmount(-200_000);
    expect((await call(anna, "POST", `/bank-transactions/${tooMuch.id}/assign`, { tenancyId: tenancy })).body.code).toBe("refund_exceeds_credit");
    const refundTx = await byAmount(-100_000);
    expect(
      (await call(anna, "POST", `/bank-transactions/${refundTx.id}/assign`, {
        tenancyId: tenancy,
        designation: [{ month: "2026-03", kind: "base_rent", amountCents: 1 }],
      })).body.code,
    ).toBe("transaction_not_assignable");

    const refund = await ok(anna, "POST", `/bank-transactions/${refundTx.id}/assign`, { tenancyId: tenancy });
    expect([refund.allocations, refund.creditCents]).toEqual([[], 7_581]);
    expect(await entryLines(refund.journalEntryId)).toEqual([
      { code: "180000", amount: -100_000, date: "2026-04-11" },
      { code: "350000", amount: 100_000, date: "2026-04-11" },
    ]);
    expect((await balance()).creditCents).toBe(7_581);

    // The refund used the credit of the oldest payment (A, 2026-02-03): it cannot be undone before the refund.
    const assignmentA = (await byAmount(100_000)).assignment.id;
    expect((await call(anna, "POST", `/transaction-assignments/${assignmentA}/undo`)).body.code).toBe("assignment_has_refunds");

    const undone = await ok(anna, "POST", `/transaction-assignments/${refund.assignmentId}/undo`);
    expect(await entryLines(undone.reversalEntryIds[0])).toEqual([
      { code: "180000", amount: 100_000, date: "2026-04-11" },
      { code: "350000", amount: -100_000, date: "2026-04-11" },
    ]);
    expect((await balance()).creditCents).toBe(107_581);
    expect((await byAmount(-100_000)).assignment).toBeNull();
  });

  it("keeps tenants apart", async () => {
    const own = await ok(ben, "POST", "/bank-accounts", { name: "Ben", iban: "GB82WEST12345698765432" });
    await ok(ben, "POST", `/bank-accounts/${own.id}/imports`, {
      format: "camt053",
      content: camt("GB82WEST12345698765432", [{ ref: "D", date: "2026-03-02", amount: "10.00", credit: true }]),
    });
    const [bensTx] = await ok(ben, "GET", "/bank-transactions");
    expect((await call(ben, "POST", `/bank-transactions/${bensTx.id}/assign`, { tenancyId: tenancy })).status).toBe(404);
    expect((await call(ben, "POST", `/bank-transactions/${paymentC}/assign`, { tenancyId: tenancy })).status).toBe(404);
    const annas = (await byAmount(200_000)).assignment.id;
    expect((await call(ben, "POST", `/transaction-assignments/${annas}/undo`)).status).toBe(404);
  });
});

describe("database guarantees", () => {
  it("refuses a refund without the credit behind it", async () => {
    const [r] = await api.sql(
      `SELECT a.id, a.tenant_id FROM transaction_assignment a JOIN bank_transaction t ON t.id = a.bank_transaction_id
       WHERE t.amount_cents = -100000 AND a.reversed_at IS NOT NULL`,
    );
    const [p] = await api.sql("SELECT id FROM transaction_assignment WHERE tenancy_id IS NOT NULL AND reversed_at IS NULL LIMIT 1");
    await expect(
      api.sql("INSERT INTO credit_refund (tenant_id, refund_assignment_id, payment_assignment_id, amount_cents) VALUES ($1, $2, $3, 1)", [
        r!.tenant_id,
        r!.id,
        p!.id,
      ]),
    ).rejects.toThrow(/refund .* uses/);
  });

  it("refuses to pay an item more than is owed", async () => {
    const [a] = await api.sql("SELECT id, tenant_id, tenancy_id, journal_entry_id FROM transaction_assignment WHERE tenancy_id IS NOT NULL AND reversed_at IS NULL LIMIT 1");
    await expect(
      api.sql(
        `INSERT INTO payment_allocation (tenant_id, assignment_id, tenancy_id, month, kind, amount_cents, journal_entry_id)
         VALUES ($1, $2, $3, '2026-01-01', 'base_rent', 1, $4)`,
        [a!.tenant_id, a!.id, a!.tenancy_id, a!.journal_entry_id],
      ),
    ).rejects.toThrow(/is paid/);
  });

  it("freezes charges, allocations, transactions and assignments", async () => {
    await expect(api.sql("UPDATE rent_charge SET amount_cents = 1")).rejects.toThrow(/immutable/);
    await expect(api.sql("DELETE FROM payment_allocation")).rejects.toThrow(/immutable/);
    await expect(api.sql("UPDATE bank_transaction SET remittance_info = 'x'")).rejects.toThrow(/immutable/);
    await expect(api.sql("UPDATE transaction_assignment SET property_id = NULL")).rejects.toThrow(/can only be undone once/);
    await expect(api.sql("DELETE FROM transaction_assignment")).rejects.toThrow(/can only be undone once/);
    await expect(api.sql("DELETE FROM credit_refund")).rejects.toThrow(/immutable/);
  });
});
