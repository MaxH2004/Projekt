import { describe, expect, it } from "vitest";
import { ibanSchema, monthSchema } from "./index.js";

describe("ibanSchema", () => {
  it("normalizes and accepts valid IBANs", () => {
    expect(ibanSchema.parse("de89 3704 0044 0532 0130 00")).toBe("DE89370400440532013000");
    expect(ibanSchema.parse("GB82WEST12345698765432")).toBe("GB82WEST12345698765432");
  });

  it("rejects a wrong checksum or format", () => {
    expect(ibanSchema.safeParse("DE89370400440532013001").success).toBe(false);
    expect(ibanSchema.safeParse("DE8937040044").success).toBe(false);
    expect(ibanSchema.safeParse("1234").success).toBe(false);
  });
});

describe("monthSchema", () => {
  it("accepts YYYY-MM only", () => {
    expect(monthSchema.safeParse("2026-01").success).toBe(true);
    expect(monthSchema.safeParse("2026-13").success).toBe(false);
    expect(monthSchema.safeParse("2026-1").success).toBe(false);
  });
});
