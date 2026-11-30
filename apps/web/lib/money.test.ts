import { describe, expect, it } from "vitest";
import { formatCents, formatMonth, parseEuroToCents } from "./money";

describe("parseEuroToCents", () => {
  it.each([
    ["800", 80_000],
    ["800,5", 80_050],
    ["800,50", 80_050],
    ["1.234,56", 123_456],
    ["1 234,56", 123_456],
    ["1 234,56", 123_456],
    ["12.50", 1_250],
    ["12.5", 1_250],
    ["1.234", 123_400],
    ["1.234.567", 123_456_700],
    [" 95,00 € ", 9_500],
    ["0", 0],
  ])("reads %j as %i cents", (input, cents) => {
    expect(parseEuroToCents(input)).toBe(cents);
  });

  it.each(["", "abc", "-5", "1,234", "12,345,67", "1.23.4", "5e3", "1,2,3"])("rejects %j", (input) => {
    expect(parseEuroToCents(input)).toBeNull();
  });
});

describe("formatting", () => {
  it("uses the locale", () => {
    expect(formatCents(123_456, "de").replace(/\s/g, " ")).toBe("1.234,56 €");
    expect(formatMonth("2026-03", "de")).toBe("März 2026");
    expect(formatMonth("2026-03", "fr")).toBe("mars 2026");
  });
});
