import { describe, expect, it } from "vitest";
import { monthlyCharges, monthPeriod } from "./rent.js";

// Expected values are calculated by hand, see the comments.

describe("monthPeriod", () => {
  it("knows the length of each month", () => {
    expect(monthPeriod("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthPeriod("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthPeriod("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
});

describe("monthlyCharges", () => {
  const ongoing = { from: "2020-01-01", to: null };

  it("charges full amounts for a whole month", () => {
    const charges = monthlyCharges("2026-11", ongoing, [
      { kind: "base_rent", amountCents: 70000n, from: "2020-01-01", to: null },
      { kind: "operating_cost_advance", amountCents: 15000n, from: "2020-01-01", to: null },
    ]);
    expect(charges).toEqual([
      { kind: "base_rent", amountCents: 70000n, dueDate: "2026-11-01" },
      { kind: "operating_cost_advance", amountCents: 15000n, dueDate: "2026-11-01" },
    ]);
  });

  it("prorates a tenancy that starts in the month and is due on its first day", () => {
    // 15 to 28 February 2026 = 14 of 28 days: 700.00 * 14 / 28 = 350.00
    const charges = monthlyCharges("2026-02", { from: "2026-02-15", to: null }, [
      { kind: "base_rent", amountCents: 70000n, from: "2026-02-15", to: null },
    ]);
    expect(charges).toEqual([{ kind: "base_rent", amountCents: 35000n, dueDate: "2026-02-15" }]);
  });

  it("prorates a tenancy that ends in the month", () => {
    // 1 to 10 April 2026 = 10 of 30 days: 500.00 * 10 / 30 = 166.666… → 166.67
    // (allocate: 16666 r 20 and 33333 r 10 of 30; the left-over cent goes to the larger remainder)
    const charges = monthlyCharges("2026-04", { from: "2020-01-01", to: "2026-04-10" }, [
      { kind: "base_rent", amountCents: 50000n, from: "2020-01-01", to: null },
    ]);
    expect(charges).toEqual([{ kind: "base_rent", amountCents: 16667n, dueDate: "2026-04-01" }]);
  });

  it("splits a month with a rent change by days and rounds through allocate", () => {
    // March 2026 has 31 days. 800.00 for 1–10 March, 900.00 from 11 March.
    // 80000 * 10 / 31 = 25806.45 → 25806 (the other share 54193.55 has the larger remainder)
    // 90000 * 21 / 31 = 60967.74 → 60968 (larger remainder than 29032.26)
    // Sum: 86774
    const charges = monthlyCharges("2026-03", ongoing, [
      { kind: "base_rent", amountCents: 80000n, from: "2020-01-01", to: "2026-03-10" },
      { kind: "base_rent", amountCents: 90000n, from: "2026-03-11", to: null },
    ]);
    expect(charges).toEqual([{ kind: "base_rent", amountCents: 86774n, dueDate: "2026-03-01" }]);
  });

  it("charges nothing outside the tenancy and skips zero amounts", () => {
    const versions = [
      { kind: "base_rent" as const, amountCents: 70000n, from: "2026-05-01", to: null },
      { kind: "heating_cost_advance" as const, amountCents: 0n, from: "2026-05-01", to: null },
    ];
    expect(monthlyCharges("2026-04", { from: "2026-05-01", to: null }, versions)).toEqual([]);
    expect(monthlyCharges("2026-07", { from: "2026-05-01", to: "2026-06-30" }, versions)).toEqual([]);
    expect(monthlyCharges("2026-05", { from: "2026-05-01", to: null }, versions)).toHaveLength(1);
  });

  it("ignores rent components dated after the end of the tenancy", () => {
    // Tenancy ends 10 June 2026; a raise recorded from 15 June charges nothing.
    // 700.00 * 10 / 30 = 233.333… → 233.33 (remainder 10 of 30 against 20 of 30 for the other share)
    const charges = monthlyCharges("2026-06", { from: "2020-01-01", to: "2026-06-10" }, [
      { kind: "base_rent", amountCents: 70000n, from: "2020-01-01", to: "2026-06-14" },
      { kind: "base_rent", amountCents: 80000n, from: "2026-06-15", to: null },
    ]);
    expect(charges).toEqual([{ kind: "base_rent", amountCents: 23333n, dueDate: "2026-06-01" }]);
  });
});

describe("monthlyCharges on a 30-day scale", () => {
  // Expected values are calculated by hand in the comments.
  const rent = (amountCents: bigint, from = "2000-01-01", to: string | null = null) => [{ kind: "base_rent", amountCents, from, to }];
  const base = (month: string, tenancy: { from: string; to: string | null }, versions: ReturnType<typeof rent>) =>
    monthlyCharges(month, tenancy, versions, "thirty_days").map((c) => c.amountCents);

  it("charges a full month in full, in February and in 31-day months", () => {
    expect(base("2026-02", { from: "2025-01-01", to: null }, rent(95_000n))).toEqual([95_000n]);
    expect(base("2026-03", { from: "2025-01-01", to: null }, rent(95_000n))).toEqual([95_000n]);
  });

  it("counts each day as 1/30 and ignores the 31st", () => {
    // January, 16th–31st → days 16–30 = 15: 80 000 × 15 / 30 = 40 000
    expect(base("2026-01", { from: "2026-01-16", to: null }, rent(80_000n))).toEqual([40_000n]);
    // Moving in on the 31st: nothing for January
    expect(base("2026-01", { from: "2026-01-31", to: null }, rent(80_000n))).toEqual([]);
    // Moving out on the 10th: 10 days: 80 000 × 10 / 30 = 26 666.67 → 26 667
    expect(base("2026-01", { from: "2025-01-01", to: "2026-01-10" }, rent(80_000n))).toEqual([26_667n]);
  });

  it("lets the last day of February count up to the 30th", () => {
    // 15–28 February 2026 → days 15–30 = 16: 90 000 × 16 / 30 = 48 000
    expect(base("2026-02", { from: "2026-02-15", to: null }, rent(90_000n))).toEqual([48_000n]);
    // Moving out on 27 February: 27 days: 90 000 × 27 / 30 = 81 000
    expect(base("2026-02", { from: "2025-01-01", to: "2026-02-27" }, rent(90_000n))).toEqual([81_000n]);
  });

  it("splits a change within the month", () => {
    // March: 1st–15th = 15 days at 80 000 (40 000), 16th–31st = days 16–30 = 15 at 90 000 (45 000): 85 000
    const versions = [...rent(80_000n, "2025-01-01", "2026-03-15"), ...rent(90_000n, "2026-03-16")];
    expect(base("2026-03", { from: "2025-01-01", to: null }, versions)).toEqual([85_000n]);
  });

  it("keeps calendar days as the default", () => {
    // April: 30 days; 16th–30th = 15: 80 000 × 15 / 30 = 40 000; January 16th–31st = 16/31: 41 290.32 → 41 290
    expect(monthlyCharges("2026-01", { from: "2026-01-16", to: null }, rent(80_000n)).map((c) => c.amountCents)).toEqual([41_290n]);
  });

  it("preserves all 30/30 days when rent changes on Feb 28 or Feb 29", () => {
    // Non-leap Feb 2026: 1–27 = 27/30 (81 000), 28 = days 28..30 = 3/30 (9 000) -> 90 000 total.
    const nonLeap = [...rent(90_000n, "2025-01-01", "2026-02-27"), ...rent(90_000n, "2026-02-28")];
    expect(base("2026-02", { from: "2025-01-01", to: null }, nonLeap)).toEqual([90_000n]);
    // Leap Feb 2028: 1–28 = 28/30 (84 000), 29 = days 29..30 = 2/30 (6 000) -> 90 000 total.
    const leap = [...rent(90_000n, "2025-01-01", "2028-02-28"), ...rent(90_000n, "2028-02-29")];
    expect(base("2028-02", { from: "2025-01-01", to: null }, leap)).toEqual([90_000n]);
    // Rejects overlapping versions of the same component kind.
    expect(() =>
      monthlyCharges("2026-02", { from: "2025-01-01", to: null }, [
        ...rent(80_000n, "2025-01-01", "2026-02-15"),
        ...rent(90_000n, "2026-02-10"),
      ]),
    ).toThrow(/Overlapping/);
  });
});
