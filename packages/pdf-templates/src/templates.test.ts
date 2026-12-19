import { SUPPORTED_LOCALES } from "@hv/contracts";
import { describe, expect, it } from "vitest";
import { CATALOGS, createTranslator, renderTemplate, renderTemplatePdf, type OperatingCostStatementData, type PaymentReminderData } from "./index.js";

const data: PaymentReminderData = {
  senderName: "Max Sample",
  senderAddress: ["Oak Road 1", "12345 Sampletown"],
  recipientAddress: ["Erika Sample", "Sample Street 1", "12345 Sampletown"],
  recipientName: "Erika Sample",
  unitLabel: "Ground floor left",
  letterDate: "2025-04-10",
  payUntil: "2025-04-24",
  iban: "DE89370400440532013000",
  items: [
    { dueDate: "2025-03-03", description: "Rent March", amountCents: 95_000n },
    { dueDate: "2025-04-03", description: "Rent April", amountCents: 123_456n },
  ],
};

describe("catalogs", () => {
  it("define the same keys and placeholders in every locale", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const locale of SUPPORTED_LOCALES) {
      expect(Object.keys(CATALOGS[locale]).sort(), locale).toEqual(Object.keys(CATALOGS.de).sort());
      for (const [key, text] of Object.entries(CATALOGS[locale])) {
        expect(text.trim().length, `${locale}:${key}`).toBeGreaterThan(0);
        expect(placeholders(text), `${locale}:${key}`).toEqual(placeholders(CATALOGS.de[key as keyof typeof CATALOGS.de]));
      }
    }
  });
});

describe("translator", () => {
  it("formats money and dates per locale", () => {
    const norm = (s: string) => s.replace(/[  ]/g, " ");
    expect(norm(createTranslator("de").money(123_456n))).toBe("1.234,56 €");
    expect(norm(createTranslator("fr").money(123_456n))).toBe("1 234,56 €");
    expect(norm(createTranslator("es").money(-5n))).toBe("-0,05 €");
    expect(createTranslator("de").date("2025-04-10")).toBe("10. April 2025");
    expect(createTranslator("fr").date("2025-04-10")).toBe("10 avril 2025");
    expect(createTranslator("es").date("2025-04-10")).toBe("10 de abril de 2025");
  });

  it("keeps large amounts exact", () => {
    expect(createTranslator("de").money(9_007_199_254_740_993_01n).replace(/ /g, " ")).toBe("9.007.199.254.740.993,01 €");
  });

  it("fails loudly on a missing parameter", () => {
    expect(() => createTranslator("de").t("paymentReminder.salutation")).toThrow(/missing parameter "name"/);
  });
});

describe("payment reminder", () => {
  it("renders in every locale with the total and the language tag", () => {
    const expected = { de: ["Zahlungserinnerung", "2.184,56"], fr: ["Rappel de paiement", "2 184,56"], es: ["Recordatorio de pago", "2184,56"] };
    for (const locale of SUPPORTED_LOCALES) {
      const out = renderTemplate("payment-reminder", locale, data).replace(/[  ]/g, " ");
      expect(out).toContain(`<html lang="${locale}">`);
      expect(out).toContain(`<h1>${expected[locale][0]}</h1>`);
      expect(out, locale).toContain(expected[locale][1]);
      expect(out).not.toMatch(/\{\w+\}/);
    }
  });

  it("escapes user data", () => {
    const out = renderTemplate("payment-reminder", "de", {
      ...data,
      recipientName: `<script>alert("x")</script>`,
      items: [{ dueDate: "2025-04-03", description: "Rent & <b>more</b>", amountCents: 1n }],
    });
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(out).toContain("Rent &amp; &lt;b&gt;more&lt;/b&gt;");
  });

  it("refuses to render without open items", () => {
    expect(() => renderTemplate("payment-reminder", "de", { ...data, items: [] })).toThrow(RangeError);
  });
});

describe("payment reminder without bank details", () => {
  it("asks for payment without naming an account", () => {
    const out = renderTemplate("payment-reminder", "de", { ...data, iban: null });
    expect(out).toContain("Bitte überweisen Sie den Betrag bis zum 24. April 2025.");
    expect(out).not.toContain("auf das Konto");
  });
});

// Tenancy T2 of apps/api/src/modules/settlement/assemble.test.ts.
const statement: OperatingCostStatementData = {
  senderName: "Max Sample",
  senderAddress: [],
  iban: null,
  recipientAddress: ["Erika <Sample>", "Linden Street 5", "12345 Sampletown"],
  recipientName: "Erika <Sample>",
  unitLabel: "Linden Street 5, B",
  letterDate: "2027-01-20",
  periodFrom: "2026-01-01",
  periodTo: "2026-12-31",
  days: 184,
  periodDays: 365,
  lines: [
    { category: "insurance", totalCostCents: 100_000n, key: "area", ownWeight: 4000, totalWeight: 10000, shareCents: 20_164n },
    { category: "street_cleaning_waste", totalCostCents: 36_500n, key: "units", ownWeight: 1, totalWeight: 2, shareCents: 9_200n },
    { category: "water_supply", totalCostCents: 73_000n, key: "persons", ownWeight: 184, totalWeight: 1095, shareCents: 12_267n },
  ],
  totalCents: 41_631n,
  advancesPaidCents: 30_000n,
  balanceCents: 11_631n,
  dueDate: "2027-02-15",
};

describe("operating cost statement", () => {
  const render = (locale: "de" | "fr" | "es", data = statement) => renderTemplate("operating-cost-statement", locale, data).replace(/[\u00a0\u202f]/g, " ");

  it("shows total cost, key, share, advances and the balance for every cost", () => {
    const out = render("de");
    expect(out).toContain("<h1>Betriebskostenabrechnung</h1>");
    expect(out).toContain("Sach- und Haftpflichtversicherung");
    expect(out).toContain("1.000,00 €");
    expect(out).toContain("Wohnfläche: 40,00 m² von 100,00 m²");
    expect(out).toContain("Einheiten: 1 von 2");
    expect(out).toContain("Personentage: 184 von 1.095");
    expect(out).toContain("201,64 €");
    expect(out).toContain("416,31 €");
    expect(out).toContain("-300,00 €");
    expect(out).toContain("an 184 von 365 Tagen");
    expect(out).toContain("Bitte überweisen Sie die Nachzahlung von 116,31 € bis zum 15. Februar 2027.");
    expect(out).toContain("Heizung und Warmwasser sind nicht Teil");
  });

  it("names the account when the sender has one, and shows the sender line", () => {
    const out = render("de", { ...statement, iban: "DE89370400440532013000", senderAddress: ["Oak Road 1", "12345 Sampletown"] });
    expect(out).toContain("bis zum 15. Februar 2027 auf das Konto DE89 3704 0044 0532 0130 00.");
    expect(out).toContain('<div class="sender">Max Sample · Oak Road 1 · 12345 Sampletown</div>');
  });

  it("escapes names and states a refund", () => {
    const out = render("de", { ...statement, advancesPaidCents: 50_000n, balanceCents: -8_369n, days: 365 });
    expect(out).toContain("Erika &lt;Sample&gt;");
    expect(out).not.toContain("<Sample>");
    expect(out).toContain("Ihr Guthaben von 83,69 € erstatten wir Ihnen.");
    expect(out).not.toContain("Tagen; Ihr Anteil");
  });

  it("renders in every locale without open placeholders", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const out = render(locale);
      expect(out).toContain(`<html lang="${locale}">`);
      expect(out, locale).not.toMatch(/\{\w+\}/);
    }
  });

  it("shows § 35a EStG labour cost shares when present and omits them otherwise", () => {
    expect(render("de")).not.toContain("§ 35a EStG");
    const out = render("de", { ...statement, section35a: { householdCents: 12_345n, craftsmanCents: 6_789n } });
    expect(out).toContain("Bescheinigung nach § 35a EStG");
    expect(out).toContain("Haushaltsnahe Dienstleistungen (§ 35a Abs. 2 EStG)");
    expect(out).toContain("123,45 €");
    expect(out).toContain("Handwerkerleistungen (§ 35a Abs. 3 EStG)");
    expect(out).toContain("67,89 €");
    for (const locale of SUPPORTED_LOCALES) {
      expect(render(locale, { ...statement, section35a: { householdCents: 100n, craftsmanCents: 200n } }), locale).not.toMatch(/\{\w+\}/);
    }
  });
});

describe("binary PDF 1.4 rendering", () => {
  const ascii = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

  it("renders valid PDF 1.4 files for payment reminders and operating cost statements in every locale", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const remPdf = renderTemplatePdf("payment-reminder", locale, data);
      const remText = ascii(remPdf);
      expect(remText.startsWith("%PDF-1.4\n"), locale).toBe(true);
      expect(remText.trimEnd().endsWith("%%EOF"), locale).toBe(true);
      expect(remText, locale).toContain("/BaseFont /Helvetica");
      expect(remText, locale).toContain("/Encoding /WinAnsiEncoding");
      expect(remText, locale).toContain("xref");
      expect(remText, locale).toContain("startxref");

      const stPdf = renderTemplatePdf("operating-cost-statement", locale, {
        ...statement,
        iban: "DE89370400440532013000",
        senderAddress: ["Oak Road 1", "12345 Sampletown"],
        section35a: { householdCents: 12_345n, craftsmanCents: 6_789n },
      });
      const stText = ascii(stPdf);
      expect(stText.startsWith("%PDF-1.4\n"), locale).toBe(true);
      expect(stText.trimEnd().endsWith("%%EOF"), locale).toBe(true);
      // Euro sign encoded as WinAnsi octal \200.
      expect(stText, locale).toContain("\\200");
    }
  });

  it("paginates long tables across multiple A4 pages with exact xref offsets", () => {
    const manyItems = Array.from({ length: 35 }, (_, i) => ({
      dueDate: "2025-04-03",
      description: `Monatsmiete Position ${i + 1} mit Umlauten äöü und Betrag`,
      amountCents: 10_000n,
    }));
    const bytes = renderTemplatePdf("payment-reminder", "de", { ...data, items: manyItems });
    const text = ascii(bytes);
    const countMatch = /\/Count (\d+)/.exec(text);
    expect(Number(countMatch?.[1])).toBeGreaterThanOrEqual(2);
    expect(text).toContain("Seite 1 von 2");
    expect(text).toContain("Seite 2 von 2");

    // Verify startxref points directly to the xref table.
    const startXref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
    expect(ascii(bytes.subarray(startXref, startXref + 4))).toBe("xref");
  });

  it("renders correction statement delta, omits heating disclaimer when heating is included, and rejects invalid dates", () => {
    const corrHtml = renderTemplate("operating-cost-statement", "de", {
      ...statement,
      lines: [{ category: "heating", totalCostCents: 100_000n, key: "direct", ownWeight: 1, totalWeight: 1, shareCents: 100_000n }],
      balanceCents: 20_000n,
      correction: { previousBalanceCents: 15_000n, deltaBalanceCents: 5_000n },
    });
    expect(corrHtml).toContain("Korrekturabrechnung");
    expect(corrHtml).toContain("50,00");
    expect(corrHtml).not.toContain("sind nicht Teil dieser Abrechnung");

    // French large money amount keeps currency glued (no standalone (\200) Tj line).
    const frPdf = ascii(
      renderTemplatePdf("payment-reminder", "fr", {
        ...data,
        items: [{ dueDate: "2025-04-03", description: "Loyer", amountCents: 123_456_789n }],
      }),
    );
    expect(frPdf).not.toContain("(\\200) Tj");

    // Calendar date validation rejects non-existent dates like Feb 30.
    expect(() => renderTemplate("payment-reminder", "de", { ...data, letterDate: "2026-02-30" })).toThrow(RangeError);
  });

  it("renders combined operating, heating (HeizkostenV) and CO2 (CO2KostAufG) statement in HTML and PDF", () => {
    const combined = {
      ...statement,
      heating: {
        heatingTotalCents: 200_000n,
        hotWaterTotalCents: 50_000n,
        heatingConsumptionSharePercent: 70,
        hotWaterConsumptionSharePercent: 70,
        heatingBaseCents: 30_000n,
        heatingConsumptionCents: 70_000n,
        hotWaterBaseCents: 7_500n,
        hotWaterConsumptionCents: 17_500n,
        reductionCents: 0n,
        totalCents: 125_000n,
        co2: {
          emissionTenthKgPerSqm: 285,
          tier: 6,
          landlordPercent: 50,
          tenantPercent: 50,
          landlordShareCents: 10_000n,
          tenantShareCents: 10_000n,
        },
      },
    };
    const htmlOut = renderTemplate("operating-cost-statement", "de", combined);
    expect(htmlOut).toContain("Heiz- und Warmwasserkosten (HeizkostenV)");
    expect(htmlOut).toContain("Heizung Grundkosten (30 %)");
    expect(htmlOut).toContain("Heizung Verbrauchskosten (70 %)");
    expect(htmlOut).toContain("CO2-Kostenaufteilung (CO2KostAufG): Stufe 6");
    expect(htmlOut).not.toContain("sind nicht Teil dieser Abrechnung");

    const pdfBytes = renderTemplatePdf("operating-cost-statement", "de", combined);
    const pdfText = ascii(pdfBytes);
    expect(pdfText).toContain("%PDF-1.4");
    expect(pdfText).toContain("Heiz- und Warmwasserkosten");
    expect(pdfText).toContain("CO2KostAufG");
  });

  it("renders dunning level 2/3 payment reminders with optional fee in HTML and PDF", () => {
    const html2 = renderTemplate("payment-reminder", "de", { ...data, level: 2, feeCents: 500n });
    expect(html2).toContain("1. Mahnung");
    expect(html2).toContain("Mahngebühr");
    expect(html2).toContain("5,00");

    const pdf3 = ascii(renderTemplatePdf("payment-reminder", "de", { ...data, level: 3, feeCents: 1_000n }));
    expect(pdf3).toContain("%PDF-1.4");
    expect(pdf3).toContain("2. Mahnung");
    expect(pdf3).toContain("10,00");
  });

  it("renders heating-only statements without an empty operating table and avoids 'Stufe 0' for non-residential CO2", () => {
    const heatingOnlyCommercial = {
      ...statement,
      lines: [],
      totalCents: 125_000n,
      advancesPaidCents: 100_000n,
      balanceCents: 25_000n,
      heating: {
        heatingTotalCents: 200_000n,
        hotWaterTotalCents: 50_000n,
        heatingConsumptionSharePercent: 70,
        hotWaterConsumptionSharePercent: 70,
        heatingBaseCents: 30_000n,
        heatingConsumptionCents: 70_000n,
        hotWaterBaseCents: 7_500n,
        hotWaterConsumptionCents: 17_500n,
        reductionCents: 0n,
        totalCents: 125_000n,
        co2: {
          emissionTenthKgPerSqm: 400,
          tier: 0,
          landlordPercent: 50,
          tenantPercent: 50,
          landlordShareCents: 10_000n,
          tenantShareCents: 10_000n,
        },
      },
    };
    const htmlOut = renderTemplate("operating-cost-statement", "de", heatingOnlyCommercial);
    expect(htmlOut).not.toContain("<tbody></tbody>");
    expect(htmlOut).toContain("Gesamtabrechnung");
    expect(htmlOut).toContain("CO2KostAufG, Nichtwohngebäude");
    expect(htmlOut).toContain("§ 8 CO2KostAufG");
    expect(htmlOut).not.toContain("Stufe 0");
    expect(htmlOut.indexOf("Heiz- und Warmwasserkosten")).toBeLessThan(htmlOut.indexOf("Gesamtabrechnung"));

    const pdfText = ascii(renderTemplatePdf("operating-cost-statement", "de", heatingOnlyCommercial));
    expect(pdfText).toContain("%PDF-1.4");
    expect(pdfText).toContain("Nichtwohngeb");
    expect(pdfText).toContain("Gesamtabrechnung");
    expect(pdfText).not.toContain("Stufe 0");
  });
});
