import { describe, expect, it } from "vitest";
import { allocatePayment, monthlyCharge, monthPeriod, type OpenItem } from "./index.js";

// Every expected value is calculated by hand in the comment next to it.
const always = (amountCents: bigint) => [{ from: "2000-01-01", to: null, amountCents }];
const open = { from: "2025-01-01", to: null };

describe("monthPeriod", () => {
  it("knows the length of each month", () => {
    expect(monthPeriod("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthPeriod("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthPeriod("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(() => monthPeriod("2026-13")).toThrow(RangeError);
  });
});

describe("monthlyCharge by calendar days", () => {
  it("charges a full month with the full amount", () => {
    expect(monthlyCharge("2026-03", open, always(95_000n), "calendar_days")).toBe(95_000n);
  });

  it("charges a tenancy starting mid-month by days", () => {
    // April: 30 days; 16th–30th = 15 days; 80 000 × 15 / 30 = 40 000
    expect(monthlyCharge("2026-04", { from: "2026-04-16", to: null }, always(80_000n), "calendar_days")).toBe(40_000n);
  });

  it("rounds half up", () => {
    // February 2026: 28 days; 1st–10th = 10 days; 100 001 × 10 / 28 = 35 714.64 → 35 715
    expect(monthlyCharge("2026-02", { from: "2025-01-01", to: "2026-02-10" }, always(100_001n), "calendar_days")).toBe(35_715n);
    // 1 × 15 / 30 = 0.5 → 1; 1 × 14 / 30 = 0.47 → 0
    expect(monthlyCharge("2026-04", { from: "2026-04-16", to: null }, always(1n), "calendar_days")).toBe(1n);
    expect(monthlyCharge("2026-04", { from: "2026-04-17", to: null }, always(1n), "calendar_days")).toBe(0n);
  });

  it("splits a rent change within the month by days", () => {
    // June: 30 days; 15 days at 80 000, 15 days at 90 000 → (1 200 000 + 1 350 000) / 30 = 85 000
    const versions = [
      { from: "2025-01-01", to: "2026-06-15", amountCents: 80_000n },
      { from: "2026-06-16", to: null, amountCents: 90_000n },
    ];
    expect(monthlyCharge("2026-06", open, versions, "calendar_days")).toBe(85_000n);
  });

  it("charges nothing outside the tenancy or without an amount", () => {
    expect(monthlyCharge("2026-03", { from: "2026-04-01", to: null }, always(95_000n), "calendar_days")).toBe(0n);
    expect(monthlyCharge("2026-03", { from: "2025-01-01", to: "2026-02-28" }, always(95_000n), "calendar_days")).toBe(0n);
    expect(monthlyCharge("2026-03", open, [], "calendar_days")).toBe(0n);
  });
});

describe("monthlyCharge by 30-day months", () => {
  it("charges a full month with the full amount, also in February and 31-day months", () => {
    expect(monthlyCharge("2026-02", open, always(95_000n), "thirty_days")).toBe(95_000n);
    expect(monthlyCharge("2026-03", open, always(95_000n), "thirty_days")).toBe(95_000n);
  });

  it("counts each day as 1/30 and ignores the 31st", () => {
    // January: 16th–31st → days 16–30 = 15; 80 000 × 15 / 30 = 40 000
    expect(monthlyCharge("2026-01", { from: "2026-01-16", to: null }, always(80_000n), "thirty_days")).toBe(40_000n);
    // Moving in on the 31st: 0 days
    expect(monthlyCharge("2026-01", { from: "2026-01-31", to: null }, always(80_000n), "thirty_days")).toBe(0n);
    // Moving out on the 10th: 10 days; 80 000 × 10 / 30 = 26 666.67 → 26 667
    expect(monthlyCharge("2026-01", { from: "2025-01-01", to: "2026-01-10" }, always(80_000n), "thirty_days")).toBe(26_667n);
  });

  it("lets the last day of February count up to the 30th", () => {
    // February 2026, 15th–28th → days 15–30 = 16; 90 000 × 16 / 30 = 48 000
    expect(monthlyCharge("2026-02", { from: "2026-02-15", to: null }, always(90_000n), "thirty_days")).toBe(48_000n);
    // Moving out on 27 February: days 1–27 = 27; 90 000 × 27 / 30 = 81 000
    expect(monthlyCharge("2026-02", { from: "2025-01-01", to: "2026-02-27" }, always(90_000n), "thirty_days")).toBe(81_000n);
  });

  it("splits a rent change within the month", () => {
    // March: 1st–15th = 15 days at 80 000, 16th–31st = days 16–30 = 15 at 90 000 → 85 000
    const versions = [
      { from: "2025-01-01", to: "2026-03-15", amountCents: 80_000n },
      { from: "2026-03-16", to: null, amountCents: 90_000n },
    ];
    expect(monthlyCharge("2026-03", open, versions, "thirty_days")).toBe(85_000n);
  });
});

describe("allocatePayment", () => {
  const items: OpenItem[] = [
    { key: "feb-base", month: "2026-02", openCents: 80_000n },
    { key: "feb-op", month: "2026-02", openCents: 20_000n },
    { key: "jan-base", month: "2026-01", openCents: 80_000n },
    { key: "jan-op", month: "2026-01", openCents: 20_000n },
    { key: "jan-paid", month: "2026-01", openCents: 0n },
  ];

  it("pays the oldest month first and splits the rest by open amounts", () => {
    // January in full (100 000); 50 000 for February, 80 000 : 20 000 → 40 000 and 10 000
    expect(allocatePayment(150_000n, items)).toEqual({
      allocations: [
        { key: "jan-base", amountCents: 80_000n },
        { key: "jan-op", amountCents: 20_000n },
        { key: "feb-base", amountCents: 40_000n },
        { key: "feb-op", amountCents: 10_000n },
      ],
      restCents: 0n,
    });
  });

  it("gives a remaining cent to the larger remainder", () => {
    // 1 cent for February: 0.8 and 0.2 → feb-base
    expect(allocatePayment(100_001n, items).allocations.slice(2)).toEqual([{ key: "feb-base", amountCents: 1n }]);
  });

  it("returns what exceeds all open items as rest", () => {
    // Open: 200 000; 250 000 − 200 000 = 50 000
    expect(allocatePayment(250_000n, items).restCents).toBe(50_000n);
    expect(allocatePayment(1n, [])).toEqual({ allocations: [], restCents: 1n });
  });
});
