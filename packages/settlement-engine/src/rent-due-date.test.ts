import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { easterSunday, isWorkingDay, publicHolidays, rentDueDate, type FederalState } from "./index.js";

interface Fixture {
  title: string;
  reviewed: boolean;
  cases: { periodStart: string; state: FederalState | null; dueDate: string; calculation: string }[];
}
const fixture = JSON.parse(readFileSync(new URL("../fixtures/rent-due-dates-001.json", import.meta.url), "utf8")) as Fixture;

describe("rent due dates (fixture)", () => {
  it("is marked as not reviewed until a lawyer has checked it", () => {
    expect(fixture.reviewed).toBe(false);
  });
  for (const c of fixture.cases) {
    it(`${c.periodStart} in ${c.state ?? "unknown state"}: ${c.dueDate}`, () => {
      expect(rentDueDate(c.periodStart, c.state)).toBe(c.dueDate);
    });
  }
});

describe("Easter Sunday", () => {
  it("matches the dates 2025–2035 of the source table", () => {
    const source = ["2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2029-04-01", "2030-04-21", "2031-04-13", "2032-03-28", "2033-04-17", "2034-04-09", "2035-03-25"];
    expect(source.map((date) => easterSunday(Number(date.slice(0, 4))))).toEqual(source);
  });
});

describe("public holidays", () => {
  it("lists the days of a state, with Easter-dependent ones", () => {
    // 2026, Easter 5 April: Good Friday 3 April, Easter Monday 6 April, Ascension 14 May, Whit Monday 25 May, Corpus Christi 4 June.
    expect(publicHolidays(2026, "NW")).toEqual([
      "2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-06-04", "2026-10-03", "2026-11-01", "2026-12-25", "2026-12-26",
    ]);
    expect(publicHolidays(2026, "SN")).toContain("2026-11-18");
    expect(publicHolidays(2026, "TH")).toEqual(expect.arrayContaining(["2026-09-20", "2026-10-31", "2026-06-04"]));
    expect(publicHolidays(2018, "BE")).not.toContain("2018-03-08");
    expect(publicHolidays(2019, "BE")).toContain("2019-03-08");
    expect(publicHolidays(2017, "BW")).toContain("2017-10-31");
    expect(publicHolidays(2017, "HH")).toContain("2017-10-31");
    expect(publicHolidays(2017, "SH")).toContain("2017-10-31");
    expect(publicHolidays(2018, "BW")).not.toContain("2018-10-31");
  });

  it("knows that Saturday and Sunday are no working days", () => {
    expect(isWorkingDay("2026-08-01", "SH")).toBe(false);
    expect(isWorkingDay("2026-08-02", "SH")).toBe(false);
    expect(isWorkingDay("2026-08-03", "SH")).toBe(true);
  });
});
