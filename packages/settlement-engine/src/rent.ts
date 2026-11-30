import { allocate } from "./allocation.js";
import { addMonths, daysInclusive, fromDayNumber, overlapDays, toDayNumber, type IsoDate, type Period } from "./period.js";

/**
 * How a month that a tenancy covers only partly is charged (ADR 0003).
 * - `calendar_days`: each day counts with 1 / days of the month.
 * - `thirty_days`: each day counts with 1/30; the 31st does not count and the
 *   last day of February counts up to the 30th, so a full month is always 30/30.
 * Neither is prescribed by law; the rental contract decides.
 */
export type ProrationMethod = "calendar_days" | "thirty_days";
export const PRORATION_METHODS: readonly ProrationMethod[] = ["calendar_days", "thirty_days"];

/** A monthly amount valid from `from` to `to` (both included; `to: null` = open-ended). */
export interface AmountVersion {
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  readonly amountCents: bigint;
}

/** First and last day of the month `YYYY-MM`. */
export function monthPeriod(month: string): Period {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError(`Invalid month: ${month}`);
  const from = `${month}-01`;
  return { from, to: fromDayNumber(toDayNumber(addMonths(from, 1)) - 1) };
}

/**
 * What a tenancy owes for one rent component in one month: the monthly amount
 * of every day covered by the tenancy, weighted by the proration method, summed
 * and rounded half up. A full month with one amount gives exactly that amount.
 */
export function monthlyCharge(
  month: string,
  tenancy: { from: IsoDate; to: IsoDate | null },
  versions: readonly AmountVersion[],
  method: ProrationMethod,
): bigint {
  const period = monthPeriod(month);
  const start = Math.max(toDayNumber(period.from), toDayNumber(tenancy.from));
  const end = Math.min(toDayNumber(period.to), tenancy.to === null ? Infinity : toDayNumber(tenancy.to));
  if (end < start) return 0n;
  const covered: Period = { from: fromDayNumber(start), to: fromDayNumber(end) };

  const divisor = method === "calendar_days" ? BigInt(daysInclusive(period)) : 30n;
  let weighted = 0n;
  for (const version of versions) {
    if (version.amountCents < 0n) throw new RangeError("Amounts must not be negative");
    const days = overlapDays(covered, version);
    if (days === 0) continue;
    const vStart = Math.max(toDayNumber(covered.from), toDayNumber(version.from));
    const part: Period = { from: fromDayNumber(vStart), to: fromDayNumber(vStart + days - 1) };
    const weight = method === "calendar_days" ? BigInt(days) : BigInt(thirtyDayCount(part, period));
    weighted += version.amountCents * weight;
  }
  return (weighted * 2n + divisor) / (divisor * 2n);
}

/** Days of `part` (inside `month`) under the 30-day convention. */
function thirtyDayCount(part: Period, month: Period): number {
  const lastDay = Number(month.to.slice(8));
  const dayOf = (date: IsoDate) => Number(date.slice(8));
  // Day index on a 30-day scale: the last day of a short month becomes 30, the 31st stays 31 (beyond the scale).
  const scaled = (day: number) => (day === lastDay && lastDay < 30 ? 30 : day);
  const first = scaled(dayOf(part.from));
  const last = Math.min(scaled(dayOf(part.to)), 30);
  return Math.max(0, last - first + 1);
}

export interface OpenItem {
  /** Identifies the open item to the caller, e.g. tenancy, month and component. */
  readonly key: string;
  /** YYYY-MM */
  readonly month: string;
  readonly openCents: bigint;
}

/**
 * Allocates a payment to open items (ADR 0003): oldest month first; a month
 * that cannot be paid in full gets the rest split in proportion to the open
 * amounts of its items. Whatever exceeds all open items is returned as `rest`.
 */
export function allocatePayment(amountCents: bigint, items: readonly OpenItem[]): { allocations: { key: string; amountCents: bigint }[]; restCents: bigint } {
  if (amountCents <= 0n) throw new RangeError("A payment must be positive");
  const open = items.filter((i) => i.openCents > 0n);
  const months = [...new Set(open.map((i) => i.month))].sort();
  const allocations: { key: string; amountCents: bigint }[] = [];
  let rest = amountCents;
  for (const month of months) {
    if (rest === 0n) break;
    const ofMonth = open.filter((i) => i.month === month);
    const monthOpen = ofMonth.reduce((sum, i) => sum + i.openCents, 0n);
    const shares = rest >= monthOpen ? ofMonth.map((i) => i.openCents) : allocate(rest, ofMonth.map((i) => i.openCents));
    ofMonth.forEach((item, i) => {
      if (shares[i]! > 0n) allocations.push({ key: item.key, amountCents: shares[i]! });
    });
    rest -= shares.reduce((sum, s) => sum + s, 0n);
  }
  return { allocations, restCents: rest };
}
