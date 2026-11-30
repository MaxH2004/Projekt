import { FORMAT_LOCALE, type Locale } from "@hv/contracts";

/** Formats cents as euros for the locale. */
export function formatCents(cents: number, locale: Locale): string {
  return new Intl.NumberFormat(FORMAT_LOCALE[locale], { style: "currency", currency: "EUR" }).format(cents / 100);
}

/** Formats an ISO date (YYYY-MM-DD) for the locale. */
export function formatDate(iso: string, locale: Locale): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(FORMAT_LOCALE[locale], { timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Formats a month (YYYY-MM) for the locale, e.g. "März 2026". */
export function formatMonth(month: string, locale: Locale): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Intl.DateTimeFormat(FORMAT_LOCALE[locale], { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * Reads an amount in euros as typed by a user of any supported locale and
 * returns cents, or null when it is not a valid non-negative amount.
 *
 * All supported locales write the decimal comma ("1.234,56", "1 234,56").
 * A point is read as decimal separator only when it is the only separator
 * and followed by one or two digits ("12.5", "12.50"); otherwise points and
 * spaces are thousands separators. Never goes through a floating-point number.
 */
export function parseEuroToCents(input: string): number | null {
  let text = input.trim().replace(/[\s  ]/g, "").replace(/€$/, "");
  if (text === "") return null;
  if (!text.includes(",") && /^\d+\.\d{1,2}$/.test(text)) text = text.replace(".", ",");
  if (!/^\d{1,3}(\.?\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.replace(/\./g, "").split(",") as [string, string?];
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return cents > 100_000_000_000n ? null : Number(cents);
}

/** Formats hundredths (e.g. an area in hundredths of a m²) with two decimals. */
export function formatHundredths(value: number, locale: Locale): string {
  return new Intl.NumberFormat(FORMAT_LOCALE[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);
}

/** Formats an ISO timestamp in German time for the locale. */
export function formatDateTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(FORMAT_LOCALE[locale], { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "medium" }).format(new Date(iso));
}
