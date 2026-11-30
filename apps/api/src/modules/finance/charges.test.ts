import { describe, expect, it } from "vitest";
import { allocatePayment, monthlyCharge, monthPeriod, type OpenCharge } from "./charges.js";

// Expected values are calculated by hand in the comments.
describe("monthlyCharge", () => {
  const always = (amountCents: bigint) => [{ from: "2000-01-01", to: null, amountCents }];

  it("knows the length of each month", () => {
    expect(monthPeriod("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthPeriod("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthPeriod("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("charges a full month with the full amount", () => {
    expect(monthlyCharge("2026-03", { from: "2025-01-01", to: null }, always(95_000n))).toBe(95_000n);
  });

  it("charges a tenancy starting mid-month by days", () => {
    // April has 30 days; 16th to 30th = 15 days; 80 000 × 15 / 30 = 40 000
    expect(monthlyCharge("2026-04", { from: "2026-04-16", to: null }, always(80_000n))).toBe(40_000n);
  });

  it("rounds half up", () => {
    // February 2026 has 28 days; 1st to 10th = 10 days; 100 001 × 10 / 28 = 35 714.64 → 35 715
    expect(monthlyCharge("2026-02", { from: "2025-01-01", to: "2026-02-10" }, always(100_001n))).toBe(35_715n);
    // 1 × 15 / 30 = 0.5 → 1; 1 × 14 / 30 = 0.47 → 0
    expect(monthlyCharge("2026-04", { from: "2026-04-16", to: null }, always(1n))).toBe(1n);
    expect(monthlyCharge("2026-04", { from: "2026-04-17", to: null }, always(1n))).toBe(0n);
  });

  it("splits a rent change within the month by days", () => {
    // June has 30 days: 15 days at 80 000 and 15 days at 90 000 → (1 200 000 + 1 350 000) / 30 = 85 000
    const versions = [
      { from: "2025-01-01", to: "2026-06-15", amountCents: 80_000n },
      { from: "2026-06-16", to: null, amountCents: 90_000n },
    ];
    expect(monthlyCharge("2026-06", { from: "2025-01-01", to: null }, versions)).toBe(85_000n);
  });

  it("charges nothing outside the tenancy or without an amount", () => {
    expect(monthlyCharge("2026-03", { from: "2026-04-01", to: null }, always(95_000n))).toBe(0n);
    expect(monthlyCharge("2026-03", { from: "2025-01-01", to: "2026-02-28" }, always(95_000n))).toBe(0n);
    expect(monthlyCharge("2026-03", { from: "2025-01-01", to: null }, [])).toBe(0n);
  });
});

describe("allocatePayment", () => {
  const charges: OpenCharge[] = [
    { id: "feb-base", month: "2026-02", kind: "base_rent", openCents: 80_000n },
    { id: "feb-op", month: "2026-02", kind: "operating_cost_advance", openCents: 20_000n },
    { id: "jan-base", month: "2026-01", kind: "base_rent", openCents: 80_000n },
    { id: "jan-op", month: "2026-01", kind: "operating_cost_advance", openCents: 20_000n },
    { id: "jan-paid", month: "2026-01", kind: "heating_cost_advance", openCents: 0n },
  ];

  it("pays the oldest month first and splits the rest by open amounts", () => {
    // January in full (100 000); 50 000 left for February, 80 000 : 20 000 → 40 000 and 10 000
    expect(allocatePayment(150_000n, charges)).toEqual([
      { chargeId: "jan-base", amountCents: 80_000n },
      { chargeId: "jan-op", amountCents: 20_000n },
      { chargeId: "feb-base", amountCents: 40_000n },
      { chargeId: "feb-op", amountCents: 10_000n },
    ]);
  });

  it("gives a remaining cent to the larger component", () => {
    // 1 cent for February: 0.8 and 0.2 → the larger remainder gets it
    expect(allocatePayment(100_001n, charges)!.slice(2)).toEqual([{ chargeId: "feb-base", amountCents: 1n }]);
  });

  it("pays everything open exactly", () => {
    expect(allocatePayment(200_000n, charges)!.reduce((s, a) => s + a.amountCents, 0n)).toBe(200_000n);
  });

  it("refuses a payment larger than everything open", () => {
    expect(allocatePayment(200_001n, charges)).toBeNull();
    expect(allocatePayment(1n, [])).toBeNull();
  });
});
