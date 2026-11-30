import { SUPPORTED_LOCALES } from "@hv/contracts";
import { describe, expect, it } from "vitest";
import { createTranslate, MESSAGES } from "./messages";

describe("interface messages", () => {
  it("define the same keys and placeholders in every locale", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const locale of SUPPORTED_LOCALES) {
      expect(Object.keys(MESSAGES[locale]).sort(), locale).toEqual(Object.keys(MESSAGES.de).sort());
      for (const [key, text] of Object.entries(MESSAGES[locale])) {
        expect(text.trim().length, `${locale}:${key}`).toBeGreaterThan(0);
        expect(placeholders(text), `${locale}:${key}`).toEqual(placeholders(MESSAGES.de[key as keyof typeof MESSAGES.de]));
      }
    }
  });

  it("has a name for every supported language", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const t = createTranslate(locale);
      for (const code of SUPPORTED_LOCALES) expect(t(`language.${code}`).length).toBeGreaterThan(0);
    }
  });
});

describe("translations the interface builds at run time", () => {
  it("cover every API error code", async () => {
    const { ERROR_CODES } = await import("@hv/contracts");
    for (const code of ERROR_CODES) expect(Object.keys(MESSAGES.de), code).toContain(`error.${code}`);
  });

  it("cover every rent component, unit usage and proration method", async () => {
    const { FEDERAL_STATES, PRORATION_METHODS, RENT_COMPONENT_KINDS, UNIT_USAGES } = await import("@hv/contracts");
    const keys = [
      ...FEDERAL_STATES.map((s) => `state.${s}`),
      ...RENT_COMPONENT_KINDS.map((k) => `rent.${k}`),
      ...UNIT_USAGES.map((u) => `usage.${u}`),
      ...PRORATION_METHODS.map((m) => `proration.${m}`),
      "transactions.unassigned",
      "transactions.assigned",
      "transactions.all",
    ];
    for (const key of keys) expect(Object.keys(MESSAGES.de), key).toContain(key);
  });
});
