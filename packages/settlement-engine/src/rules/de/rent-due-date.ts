import { fromDayNumber, toDayNumber, type IsoDate } from "../../period.js";

/**
 * Due date of rent under § 556b (1) BGB and public holidays per federal state.
 * Sources and the interpretation are in docs/domain-rules/rent-due-date.md;
 * not reviewed by a lawyer.
 */

/** German federal states, ISO 3166-2:DE codes without the "DE-" prefix. */
export type FederalState = "BW" | "BY" | "BE" | "BB" | "HB" | "HH" | "HE" | "MV" | "NI" | "NW" | "RP" | "SL" | "SN" | "ST" | "SH" | "TH";
export const FEDERAL_STATES: readonly FederalState[] = ["BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH"];

const ALL = FEDERAL_STATES;

interface HolidayRule {
  readonly name: string;
  /** Fixed date "MM-DD", or days after Easter Sunday. */
  readonly date: string | { readonly easterOffset: number } | "repentance_day";
  /** States where the day is a holiday; "partly" days count for the whole state (see the doc). */
  readonly states: readonly FederalState[];
  readonly fromYear?: number;
  readonly onlyYears?: readonly number[];
}

/**
 * Public holidays that can fall on a weekday. Sundays and days that are always
 * Sundays (Easter Sunday, Whit Sunday) are left out: they are never working
 * days anyway. Days that are holidays only in some municipalities of a state
 * (Corpus Christi in SN and TH, Assumption Day and the Augsburg Peace Festival
 * in BY) count for the whole state, so a due date is never too early.
 */
const RULES: readonly HolidayRule[] = [
  { name: "new_year", date: "01-01", states: ALL },
  { name: "epiphany", date: "01-06", states: ["BW", "BY", "ST"] },
  { name: "womens_day", date: "03-08", states: ["BE"], fromYear: 2019 },
  { name: "womens_day", date: "03-08", states: ["MV"], fromYear: 2023 },
  { name: "good_friday", date: { easterOffset: -2 }, states: ALL },
  { name: "easter_monday", date: { easterOffset: 1 }, states: ALL },
  { name: "labour_day", date: "05-01", states: ALL },
  { name: "liberation_day", date: "05-08", states: ["BE"], onlyYears: [2020, 2025] },
  { name: "ascension_day", date: { easterOffset: 39 }, states: ALL },
  { name: "whit_monday", date: { easterOffset: 50 }, states: ALL },
  { name: "corpus_christi", date: { easterOffset: 60 }, states: ["BW", "BY", "HE", "NW", "RP", "SL", "SN", "TH"] },
  { name: "augsburg_peace_festival", date: "08-08", states: ["BY"] },
  { name: "assumption_day", date: "08-15", states: ["BY", "SL"] },
  { name: "world_childrens_day", date: "09-20", states: ["TH"], fromYear: 2019 },
  { name: "german_unity_day", date: "10-03", states: ALL },
  { name: "reformation_day", date: "10-31", states: ["BB", "MV", "SN", "ST", "TH"] },
  { name: "reformation_day", date: "10-31", states: ["HB", "HH", "NI", "SH"], fromYear: 2018 },
  { name: "reformation_day", date: "10-31", states: ALL, onlyYears: [2017] },
  { name: "all_saints_day", date: "11-01", states: ["BW", "BY", "NW", "RP", "SL"] },
  { name: "repentance_day", date: "repentance_day", states: ["SN"] },
  { name: "christmas_day", date: "12-25", states: ALL },
  { name: "boxing_day", date: "12-26", states: ALL },
];

/**
 * Easter Sunday of a Gregorian year (anonymous Gregorian algorithm, Meeus,
 * Jones, Butcher). Checked against the dates 2025–2035 in the source.
 */
export function easterSunday(year: number): IsoDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Day of the week, 0 = Sunday … 6 = Saturday. 1970-01-01 was a Thursday. */
function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7;
}

/** Repentance Day: the Wednesday before 23 November (between 16 and 22 November). */
function repentanceDay(year: number): IsoDate {
  const nov23 = toDayNumber(`${year}-11-23`);
  const back = (weekday(nov23) - 3 + 7) % 7 || 7;
  return fromDayNumber(nov23 - back);
}

/** Holidays per year and state; the rules are fixed, so each set is computed once. */
const cache = new Map<string, ReadonlySet<IsoDate>>();

function holidaySet(year: number, state: FederalState | null): ReadonlySet<IsoDate> {
  const key = `${year}:${state ?? "*"}`;
  let set = cache.get(key);
  if (!set) {
    set = new Set(computeHolidays(year, state));
    cache.set(key, set);
  }
  return set;
}

/**
 * Public holidays of a year in a state, as sorted ISO dates. Without a state
 * every holiday of any state counts, so a due date is never too early.
 */
export function publicHolidays(year: number, state: FederalState | null): IsoDate[] {
  return [...holidaySet(year, state)];
}

function computeHolidays(year: number, state: FederalState | null): IsoDate[] {
  const easter = toDayNumber(easterSunday(year));
  const dates = new Set<IsoDate>();
  for (const rule of RULES) {
    if (state !== null && !rule.states.includes(state)) continue;
    if (rule.fromYear !== undefined && year < rule.fromYear) continue;
    if (rule.onlyYears !== undefined && !rule.onlyYears.includes(year)) continue;
    const date =
      rule.date === "repentance_day"
        ? repentanceDay(year)
        : typeof rule.date === "string"
          ? `${year}-${rule.date}`
          : fromDayNumber(easter + rule.date.easterOffset);
    dates.add(date);
  }
  return [...dates].sort();
}

/** Monday to Friday and not a public holiday in the state (Saturday does not count, BGH VIII ZR 129/09). */
export function isWorkingDay(date: IsoDate, state: FederalState | null): boolean {
  const day = toDayNumber(date);
  const wd = weekday(day);
  if (wd === 0 || wd === 6) return false;
  return !holidaySet(Number(date.slice(0, 4)), state).has(date);
}

/**
 * Last day the rent for a period starting on `periodStart` may be paid:
 * the third working day counted from that day (§ 556b (1) BGB). For a whole
 * month `periodStart` is its first day; for the first, partial month of a
 * tenancy it is the first day of the tenancy.
 */
export function rentDueDate(periodStart: IsoDate, state: FederalState | null): IsoDate {
  let day = toDayNumber(periodStart);
  let count = 0;
  for (;;) {
    const wd = weekday(day);
    if (wd !== 0 && wd !== 6) {
      const iso = fromDayNumber(day);
      if (!holidaySet(Number(iso.slice(0, 4)), state).has(iso)) {
        count += 1;
        if (count === 3) return iso;
      }
    }
    day += 1;
  }
}
