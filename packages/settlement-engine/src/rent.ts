import { allocate } from "./allocation.js";
import { addMonths, daysInclusive, fromDayNumber, overlapDays, toDayNumber, type Period } from "./period.js";

/** Rent component kinds are named by the caller; the engine only groups by them. */
type RentComponentKind = string;

/** One amount of a rent component with its validity; `to` is the last day, null = open. */
export interface ComponentVersion<K extends RentComponentKind = RentComponentKind> {
  readonly kind: K;
  readonly amountCents: bigint;
  readonly from: string;
  readonly to: string | null;
}

export interface MonthlyCharge<K extends RentComponentKind = RentComponentKind> {
  readonly kind: K;
  readonly amountCents: bigint;
  /** First day of the month, or the first day of the tenancy if it starts later. */
  readonly dueDate: string;
}

/**
 * How a month that a rent amount covers only partly is charged; the rental
 * contract decides, neither is prescribed by law.
 * - `calendar_days`: the days it applies over the days of the calendar month.
 * - `thirty_days`: every day counts 1/30; the 31st does not count and the last
 *   day of February counts up to the 30th, so a full month is always 30/30.
 */
export type ProrationMethod = "calendar_days" | "thirty_days";
export const PRORATION_METHODS: readonly ProrationMethod[] = ["calendar_days", "thirty_days"];

/** First and last day of a month given as YYYY-MM. */
export function monthPeriod(month: string): Period {
  const from = `${month}-01`;
  return { from, to: fromDayNumber(toDayNumber(addMonths(from, 1)) - 1) };
}

/**
 * The charges of one tenancy for one calendar month.
 *
 * A monthly amount applies in full when it is valid for the whole month.
 * Otherwise it is prorated by the days it applies in that month (start or end
 * of the tenancy, change of the amount), by calendar days or on a 30-day scale
 * (see `ProrationMethod`).
 * Rounding goes through `allocate`, so the days a version applies and the
 * days it does not always add up to the monthly amount.
 */
export function monthlyCharges<K extends RentComponentKind>(
  month: string,
  tenancy: { from: string; to: string | null },
  versions: readonly ComponentVersion<K>[],
  method: ProrationMethod = "calendar_days",
): MonthlyCharge<K>[] {
  const period = monthPeriod(month);
  if (tenancy.to !== null && toDayNumber(tenancy.to) < toDayNumber(tenancy.from)) {
    throw new RangeError("Tenancy end date must not be before its start date");
  }
  const seenByKind = new Map<K, { from: number; to: number }[]>();
  for (const v of versions) {
    if (v.amountCents < 0n) throw new RangeError(`Rent component ${v.kind} amount must not be negative`);
    const vFrom = toDayNumber(v.from);
    const vTo = v.to === null ? Infinity : toDayNumber(v.to);
    if (vTo < vFrom) throw new RangeError(`Rent component ${v.kind} end date must not be before its start date`);
    const list = seenByKind.get(v.kind) ?? [];
    for (const prev of list) {
      if (vFrom <= prev.to && prev.from <= vTo) {
        throw new RangeError(`Overlapping rent component versions for ${v.kind}`);
      }
    }
    list.push({ from: vFrom, to: vTo });
    seenByKind.set(v.kind, list);
  }
  const monthDays = method === "calendar_days" ? daysInclusive(period) : 30;
  if (overlapDays(period, tenancy) === 0) return [];
  const dueDate = tenancy.from > period.from ? tenancy.from : period.from;

  const totals = new Map<K, bigint>();
  for (const v of versions) {
    const from = v.from > tenancy.from ? v.from : tenancy.from;
    const to = v.to === null ? tenancy.to : tenancy.to === null || v.to < tenancy.to ? v.to : tenancy.to;
    if (to !== null && to < from) continue;
    const calendarDays = overlapDays(period, { from, to });
    if (calendarDays === 0 || v.amountCents === 0n) continue;
    const days = method === "calendar_days" ? calendarDays : thirtyDayCount(from, period, calendarDays);
    if (days === 0) continue;
    const amount = days === monthDays ? v.amountCents : allocate(v.amountCents, [BigInt(days), BigInt(monthDays - days)])[0]!;
    totals.set(v.kind, (totals.get(v.kind) ?? 0n) + amount);
  }
  return [...totals]
    .filter(([, amount]) => amount > 0n)
    .map(([kind, amountCents]) => ({ kind, amountCents, dueDate }));
}

/**
 * Days a version applies within `period`, on the 30-day scale: day numbers
 * above 30 do not count, and the last day of a shorter month counts up to the 30th.
 * Only `last` is scaled to 30 so a move-in or rent change on Feb 28/29 still
 * receives the remaining days through day 30 (e.g. Feb 1–27 = 27, Feb 28 = 3 -> 30).
 */
function thirtyDayCount(from: string, period: Period, calendarDays: number): number {
  const first = from > period.from ? from : period.from;
  const last = fromDayNumber(toDayNumber(first) + calendarDays - 1);
  const lastOfMonth = Number(period.to.slice(8));
  const firstDay = Number(first.slice(8));
  const rawLast = Number(last.slice(8));
  const lastDay = rawLast === lastOfMonth && lastOfMonth < 30 ? 30 : Math.min(rawLast, 30);
  return Math.max(0, lastDay - firstDay + 1);
}
