import { describe, expect, it } from "vitest";
import { CsvFormatError, parseBankCsv } from "../index.js";

const OWN_IBAN = "DE89 3704 0044 0532 0130 00";

describe("CSV bank statement parser", () => {
  it("parses German semicolon CSV by header names with preamble rows, quotes and thousand separators", () => {
    const csv = [
      "\uFEFFKontoumsätze;Girokonto",
      "Stand;01.04.2026",
      "Buchungstag;Valutadatum;Auftraggeber/Empfänger;IBAN;Buchungstext;Verwendungszweck;Betrag;Währung;Info",
      '02.03.26;02.03.2026;"Müller, Erika";DE02 1203 0000 0000 2020 51;Überweisung;"Miete März ""EG links""";1.250,00;EUR;Umsatz gebucht',
      "05.03.2026;05.03.2026;Stadtwerke GmbH;DE75512108001245126199;Lastschrift;Wasser Abschlag;-42,50 €;EUR;Umsatz gebucht",
      "06.03.2026;;Fremdwährung;;Karte;Ausland;-10,00;CHF;Umsatz gebucht",
      "07.03.2026;;Vormerkung;;Lastschrift;Offen;-20,00;EUR;Vorgemerkt",
    ].join("\r\n");

    const parsed = parseBankCsv(csv, OWN_IBAN, {
      delimiter: ";",
      decimalSeparator: ",",
      dateFormat: "de",
      hasHeader: true,
      skipRows: 2,
      columns: {
        bookingDate: "Buchungstag",
        valueDate: "Valutadatum",
        counterpartyName: "Auftraggeber/Empfänger",
        counterpartyIban: "IBAN",
        remittanceInfo: ["Buchungstext", "Verwendungszweck"],
        amount: "Betrag",
        currency: "Währung",
        status: "Info",
      },
    });

    expect(parsed).toMatchObject({
      iban: "DE89370400440532013000",
      skipped: [
        { reason: "not_eur", bookingDate: "2026-03-06" },
        { reason: "not_booked", bookingDate: "2026-03-07" },
      ],
      transactions: [
        {
          bookingDate: "2026-03-02",
          valueDate: "2026-03-02",
          amountCents: 125000n,
          currency: "EUR",
          counterpartyName: "Müller, Erika",
          counterpartyIban: "DE02120300000000202051",
          remittanceInfo: 'Überweisung Miete März "EG links"',
        },
        {
          bookingDate: "2026-03-05",
          valueDate: "2026-03-05",
          amountCents: -4250n,
          currency: "EUR",
          counterpartyName: "Stadtwerke GmbH",
          counterpartyIban: "DE75512108001245126199",
          remittanceInfo: "Lastschrift Wasser Abschlag",
        },
      ],
    });
    expect(parsed.transactions[0]!.providerTransactionId).toMatch(/^csv:sha256:[0-9a-f]{64}#1$/);
    expect(parsed.transactions[1]!.providerTransactionId).toMatch(/^csv:sha256:[0-9a-f]{64}#1$/);
  });

  it("supports headerless comma CSV with column indices, ISO dates and separate Soll/Haben column", () => {
    const csv = [
      "2026-03-01,850.00,H,Erika Sample,Rent",
      "2026-03-02,120.5,S,Waste Ltd,Bin",
      "2026-03-02,120.50,S,Waste Ltd,Bin",
    ].join("\n");

    const parsed = parseBankCsv(csv, OWN_IBAN, {
      delimiter: ",",
      decimalSeparator: ".",
      dateFormat: "iso",
      hasHeader: false,
      columns: {
        bookingDate: 0,
        amount: 1,
        creditDebit: 2,
        counterpartyName: 3,
        remittanceInfo: 4,
      },
    });

    expect(parsed.transactions.map((t) => t.amountCents)).toEqual([85000n, -12050n, -12050n]);
    expect(parsed.transactions[1]!.providerTransactionId.slice(0, -2)).toBe(parsed.transactions[2]!.providerTransactionId.slice(0, -2));
    expect(parsed.transactions[1]!.providerTransactionId).not.toBe(parsed.transactions[2]!.providerTransactionId);
  });

  it("rejects malformed dates, amounts, missing columns and unclosed quotes", () => {
    const base = {
      delimiter: ";" as const,
      decimalSeparator: "," as const,
      dateFormat: "de" as const,
      hasHeader: true,
      columns: { bookingDate: "Datum", amount: "Betrag" },
    };
    expect(() => parseBankCsv("Datum;Betrag\n31.02.2026;10,00", OWN_IBAN, base)).toThrow(CsvFormatError);
    expect(() => parseBankCsv("Datum;Betrag\n01.03.2026;10.00", OWN_IBAN, base)).toThrow(CsvFormatError);
    expect(() => parseBankCsv("Andere;Spalte\n01.03.2026;10,00", OWN_IBAN, base)).toThrow(/not found/);
    expect(() => parseBankCsv('Datum;Betrag\n01.03.2026;"unclosed', OWN_IBAN, base)).toThrow(/unterminated/);
    expect(() => parseBankCsv("Datum;Betrag\n", OWN_IBAN, base)).toThrow(/no data rows/);
    expect(() => parseBankCsv('Datum;Betrag\n01.03.2026;"850,00"99', OWN_IBAN, base)).toThrow(CsvFormatError);
  });

  it("skips Sparkasse 'Umsatz vorgemerkt' and zero amounts, and parses VR-Bank trailing '+' and leading currency", () => {
    const csv = [
      'Unbalanced "banner line',
      "Buchungstag;Betrag;Info",
      "01.03.2026;850,00+;Umsatz gebucht",
      "02.03.2026;EUR -42,50;Umsatz gebucht",
      "03.03.2026;0,00;Umsatz gebucht",
      "04.03.2026;100,00;Umsatz vorgemerkt",
    ].join("\n");
    const parsed = parseBankCsv(csv, OWN_IBAN, {
      delimiter: ";",
      decimalSeparator: ",",
      dateFormat: "de",
      hasHeader: true,
      skipRows: 1,
      columns: { bookingDate: "Buchungstag", amount: "Betrag", status: "Info" },
    });
    expect(parsed.transactions.map((t) => t.amountCents)).toEqual([85000n, -4250n]);
    expect(parsed.skipped).toEqual([
      { reason: "zero_amount", bookingDate: "2026-03-03" },
      { reason: "not_booked", bookingDate: "2026-03-04" },
    ]);
  });

  it("rejects out-of-range years, NUL bytes, and oversized amounts, and bounds synthetic IDs", () => {
    const base = {
      delimiter: ";" as const,
      decimalSeparator: "," as const,
      dateFormat: "iso" as const,
      hasHeader: true,
      columns: { bookingDate: "Datum", amount: "Betrag", remittanceInfo: "Text" },
    };
    expect(() => parseBankCsv("Datum;Betrag;Text\n9999-12-31;10,00;x", OWN_IBAN, base)).toThrow(CsvFormatError);
    expect(() => parseBankCsv("Datum;Betrag;Text\n1899-12-31;10,00;x", OWN_IBAN, base)).toThrow(CsvFormatError);
    expect(() => parseBankCsv("Datum;Betrag;Text\n2026-03-01;10,00;bad\0text", OWN_IBAN, base)).toThrow(/NUL/);
    expect(() => parseBankCsv("Datum;Betrag;Text\n2026-03-01;9999999999,00;big", OWN_IBAN, base)).toThrow(/maximum/);
    const longRow = parseBankCsv(`Datum;Betrag;Text\n2026-03-01;10,00;${"a".repeat(5000)}`, OWN_IBAN, base);
    expect(longRow.transactions[0]!.providerTransactionId.length).toBeLessThan(100);
  });
});
