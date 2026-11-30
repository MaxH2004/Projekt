import { describe, expect, it } from "vitest";
import { CamtParseError, parseCamt053 } from "../index.js";

// Invented data. The IBANs are the published sample IBANs, no real accounts.
const OWN = "DE89 3704 0044 0532 0130 00";
const TENANT = "DE02120300000000202051";

const entry = (body: string) => `<Ntry>${body}</Ntry>`;
const statement = (iban: string, entries: string) => `<Stmt><Id>1</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>${entries}</Stmt>`;
const camt = (stmts: string, ns = "urn:iso:std:iso:20022:tech:xsd:camt.053.001.02") =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="${ns}"><BkToCstmrStmt><GrpHdr><MsgId>1</MsgId></GrpHdr>${stmts}</BkToCstmrStmt></Document>`;

const rentPayment = entry(`
  <Amt Ccy="EUR">950.5</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts>
  <BookgDt><Dt>2026-03-02</Dt></BookgDt><ValDt><Dt>2026-03-02</Dt></ValDt>
  <AcctSvcrRef>REF-1</AcctSvcrRef>
  <NtryDtls><TxDtls>
    <RltdPties><Dbtr><Nm>Erika Musterfrau</Nm></Dbtr><DbtrAcct><Id><IBAN>${TENANT}</IBAN></Id></DbtrAcct></RltdPties>
    <RmtInf><Ustrd>Rent March</Ustrd><Ustrd>  flat 1  </Ustrd></RmtInf>
  </TxDtls></NtryDtls>`);

describe("CAMT.053", () => {
  it("reads account, amounts, dates, counterparty and remittance", () => {
    const outgoing = entry(`
      <Amt Ccy="EUR">42.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
      <BookgDt><DtTm>2026-03-05T10:00:00</DtTm></BookgDt>
      <NtryDtls><TxDtls><RltdPties><Cdtr><Pty><Nm>Water Works</Nm></Pty></Cdtr></RltdPties></TxDtls></NtryDtls>`);
    const pending = entry(`<Amt Ccy="EUR">1.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>PDNG</Sts><BookgDt><Dt>2026-03-06</Dt></BookgDt>`);
    const result = parseCamt053(camt(statement(OWN, rentPayment + outgoing + pending)));
    expect(result.iban).toBe("DE89370400440532013000");
    expect(result.transactions).toEqual([
      {
        providerTransactionId: "REF-1",
        bookingDate: "2026-03-02",
        valueDate: "2026-03-02",
        amountCents: 95_050n,
        currency: "EUR",
        counterpartyName: "Erika Musterfrau",
        counterpartyIban: TENANT,
        remittanceInfo: "Rent March flat 1",
      },
      {
        providerTransactionId: "fields|2026-03-05|-4200||Water Works|#1",
        bookingDate: "2026-03-05",
        valueDate: null,
        amountCents: -4_200n,
        currency: "EUR",
        counterpartyName: "Water Works",
        counterpartyIban: null,
        remittanceInfo: "",
      },
    ]);
  });

  it("gives identical entries without a bank reference distinct, stable ids", () => {
    const same = entry(`<Amt Ccy="EUR">10</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-01</Dt></BookgDt>`);
    const ids = () => parseCamt053(camt(statement(OWN, same + same))).transactions.map((t) => t.providerTransactionId);
    expect(ids()).toEqual(["fields|2026-03-01|1000|||#1", "fields|2026-03-01|1000|||#2"]);
    expect(ids()).toEqual(ids());
  });

  it("leaves counterparty empty for a batch entry", () => {
    const batch = entry(`<Amt Ccy="EUR">20</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-03-01</Dt></BookgDt>
      <AddtlNtryInf>Batch</AddtlNtryInf>
      <NtryDtls><TxDtls><RltdPties><Dbtr><Nm>A</Nm></Dbtr></RltdPties></TxDtls><TxDtls><RltdPties><Dbtr><Nm>B</Nm></Dbtr></RltdPties></TxDtls></NtryDtls>`);
    const [tx] = parseCamt053(camt(statement(OWN, batch))).transactions;
    expect(tx).toMatchObject({ counterpartyName: null, remittanceInfo: "Batch", amountCents: 2_000n });
  });

  it("accepts later versions and several statements of one account", () => {
    const xml = camt(statement(OWN, rentPayment) + statement(OWN, ""), "urn:iso:std:iso:20022:tech:xsd:camt.053.001.08");
    expect(parseCamt053(xml).transactions).toHaveLength(1);
  });

  it.each([
    ["not_xml", "<Document><unclosed></Document>"],
    ["no_statement", camt("")],
    ["doctype", `<!DOCTYPE x [<!ENTITY a "b">]>${camt(statement(OWN, rentPayment))}`],
    ["several_accounts", camt(statement(OWN, "") + statement(TENANT, ""))],
    ["currency", camt(statement(OWN, rentPayment.replace('Ccy="EUR"', 'Ccy="CHF"')))],
    ["amount", camt(statement(OWN, rentPayment.replace("950.5", "9.505")))],
    ["booking_date", camt(statement(OWN, rentPayment.replace("<BookgDt><Dt>2026-03-02</Dt></BookgDt>", "")))],
  ])("rejects a file: %s", (reason, xml) => {
    expect(() => parseCamt053(xml)).toThrow(expect.objectContaining({ reason }) as unknown as CamtParseError);
  });
});
