import type { RentComponentKind } from "@hv/contracts";
import { addMonths, allocate, daysInclusive, fromDayNumber, overlapDays, toDayNumber, type IsoDate, type Period } from "@hv/settlement-engine";

/** A monthly amount valid from `from` to `to` (both included; `to: null` = open-ended). */
export interface AmountVersion {
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  readonly amountCents: bigint;
}

/** First and last day of the month `YYYY-MM`. */
export function monthPeriod(month: string): Period {
  const from = `${month}-01`;
  return { from, to: fromDayNumber(toDayNumber(addMonths(from, 1)) - 1) };
}

/**
 * What a tenancy owes for one rent component in one month (ADR 0003): every
 * day of the month covered by the tenancy counts with the monthly amount
 * valid on that day; the sum is divided by the days of the month and rounded
 * half up. A full month with one amount gives exactly that amount.
 */
export function monthlyCharge(month: string, tenancy: { from: IsoDate; to: IsoDate | null }, versions: readonly AmountVersion[]): bigint {
  const period = monthPeriod(month);
  const daysInMonth = BigInt(daysInclusive(period));
  const start = Math.max(toDayNumber(period.from), toDayNumber(tenancy.from));
  const end = Math.min(toDayNumber(period.to), tenancy.to === null ? Infinity : toDayNumber(tenancy.to));
  if (end < start) return 0n;
  const covered: Period = { from: fromDayNumber(start), to: fromDayNumber(end) };

  let dayCents = 0n;
  for (const version of versions) {
    if (version.amountCents < 0n) throw new RangeError("Amounts must not be negative");
    dayCents += version.amountCents * BigInt(overlapDays(covered, version));
  }
  return (dayCents * 2n + daysInMonth) / (daysInMonth * 2n);
}

export interface OpenCharge {
  readonly id: string;
  /** YYYY-MM */
  readonly month: string;
  readonly kind: RentComponentKind;
  readonly openCents: bigint;
}

/**
 * Allocates a payment to open charges (ADR 0003): oldest month first; a month
 * that cannot be paid in full gets the rest split in proportion to the open
 * amounts of its components. Returns null when the payment is larger than
 * everything open.
 */
export function allocatePayment(amountCents: bigint, charges: readonly OpenCharge[]): { chargeId: string; amountCents: bigint }[] | null {
  if (amountCents <= 0n) throw new RangeError("A payment must be positive");
  const open = charges.filter((c) => c.openCents > 0n);
  const total = open.reduce((sum, c) => sum + c.openCents, 0n);
  if (amountCents > total) return null;

  const months = [...new Set(open.map((c) => c.month))].sort();
  const result: { chargeId: string; amountCents: bigint }[] = [];
  let rest = amountCents;
  for (const month of months) {
    if (rest === 0n) break;
    const ofMonth = open.filter((c) => c.month === month);
    const monthOpen = ofMonth.reduce((sum, c) => sum + c.openCents, 0n);
    const shares = rest >= monthOpen ? ofMonth.map((c) => c.openCents) : allocate(rest, ofMonth.map((c) => c.openCents));
    ofMonth.forEach((c, i) => {
      if (shares[i]! > 0n) result.push({ chargeId: c.id, amountCents: shares[i]! });
    });
    rest -= shares.reduce((sum, s) => sum + s, 0n);
  }
  return result;
}
