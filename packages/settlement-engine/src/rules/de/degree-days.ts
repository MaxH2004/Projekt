import { allocate } from "../../allocation.js";
import type { Occupancy, OccupancySplit } from "../../occupancy.js";
import { overlapDays, toDayNumber, type IsoDate, type Period } from "../../period.js";

/**
 * VDI 2067 Blatt 1 / DIN 4713 monthly degree-day table (`Gradtagszahlen`)
 * used under § 9b (2) HeizkostenV for mid-period tenant changes.
 *
 * Standard annual sum is 1000 ‰ (Jan 170, Feb 150, Mar 130, Apr 80, May 40,
 * Jun–Aug 40 total = 40/3 each, Sep 30, Oct 80, Nov 120, Dec 160).
 * Stored scaled by 3 (sum = 3000) so June, July, and August are exact integers.
 */
export const VDI_2067_MONTHLY_THIRD_PROMILLE: readonly number[] = [
  510, // January   (170 ‰)
  450, // February  (150 ‰)
  390, // March     (130 ‰)
  240, // April     (80 ‰)
  120, // May       (40 ‰)
  40, // June      (40/3 ‰)
  40, // July      (40/3 ‰)
  40, // August    (40/3 ‰)
  90, // September (30 ‰)
  240, // October   (80 ‰)
  360, // November  (120 ‰)
  480, // December  (160 ‰)
] as const;

/** LCM(28, 29, 30, 31) so every partial-month proration is an exact integer. */
const DAY_DENOMINATOR = 377_580n;

function monthBounds(year: number, monthIndex: number): { from: IsoDate; to: IsoDate; days: number } {
  const days = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const mm = String(monthIndex + 1).padStart(2, "0");
  const dd = String(days).padStart(2, "0");
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${dd}`, days };
}

/**
 * Exact scaled VDI 2067 degree-day weight of a date range (inclusive).
 * Full calendar year equals `3000n * 377_580n = 1_132_740_000n` (representing 1000 ‰).
 */
export function degreeDayWeight(range: Period): bigint {
  toDayNumber(range.from);
  toDayNumber(range.to);
  if (range.from > range.to) return 0n;

  const startYear = Number(range.from.slice(0, 4));
  const startMonth = Number(range.from.slice(5, 7)) - 1;
  const endYear = Number(range.to.slice(0, 4));
  const endMonth = Number(range.to.slice(5, 7)) - 1;

  let weight = 0n;
  for (let y = startYear, m = startMonth; y < endYear || (y === endYear && m <= endMonth); ) {
    const mb = monthBounds(y, m);
    const days = overlapDays(range, mb);
    if (days > 0) {
      const monthWeight = BigInt(VDI_2067_MONTHLY_THIRD_PROMILLE[m]!);
      weight += monthWeight * BigInt(days) * (DAY_DENOMINATOR / BigInt(mb.days));
    }
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return weight;
}

/**
 * Splits a unit's heating base cost across occupancies and vacancy using
 * VDI 2067 degree-days (§ 9b (2) HeizkostenV).
 */
export function splitByDegreeDays(amountCents: bigint, period: Period, occupancies: readonly Occupancy[]): OccupancySplit {
  const periodStart = toDayNumber(period.from);
  const periodEnd = toDayNumber(period.to);
  const totalDays = periodEnd - periodStart + 1;
  const totalWeight = degreeDayWeight(period);

  const active = occupancies
    .map((o) => {
      if (o.to !== null && toDayNumber(o.to) < toDayNumber(o.from)) {
        throw new RangeError(`Occupancy ${o.id} ends before it starts: ${o.from} – ${o.to}`);
      }
      const start = Math.max(periodStart, toDayNumber(o.from));
      const end = Math.min(periodEnd, o.to === null ? Infinity : toDayNumber(o.to));
      const from = o.from > period.from ? o.from : period.from;
      const to = o.to !== null && o.to < period.to ? o.to : period.to;
      return { id: o.id, start, end, days: Math.max(0, end - start + 1), from, to };
    })
    .filter((o) => o.days > 0)
    .sort((a, b) => a.start - b.start);

  for (let i = 1; i < active.length; i++) {
    if (active[i]!.start <= active[i - 1]!.end) {
      throw new RangeError(`Overlapping occupancies ${active[i - 1]!.id} and ${active[i]!.id}`);
    }
  }

  const occWeights = active.map((o) => degreeDayWeight({ from: o.from, to: o.to }));
  const occupiedWeight = occWeights.reduce((sum, w) => sum + w, 0n);
  const vacantWeight = totalWeight - occupiedWeight;
  const occupiedDays = active.reduce((sum, o) => sum + o.days, 0);
  const vacantDays = totalDays - occupiedDays;

  const shares = allocate(amountCents, [...occWeights, vacantWeight]);
  return {
    shares: active.map((o, i) => ({ id: o.id, days: o.days, amountCents: shares[i]! })),
    vacancy: { days: vacantDays, amountCents: shares[active.length]! },
  };
}
