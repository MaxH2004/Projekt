import { allocate } from "./allocation.js";
import { splitByOccupancy } from "./occupancy.js";
import { addMonths, daysInclusive, overlapDays, settlementDeadline, toDayNumber, type IsoDate, type Period } from "./period.js";
import { resolveRuleSet } from "./rules/index.js";

/**
 * Operating cost categories with their number in § 2 BetrKV.
 * See docs/domain-rules/operating-costs.md.
 */
export const OPERATING_COST_CATEGORIES = {
  public_charges: 1,
  water_supply: 2,
  drainage: 3,
  heating: 4,
  hot_water: 5,
  combined_heating_hot_water: 6,
  lift: 7,
  street_cleaning_waste: 8,
  building_cleaning_pest_control: 9,
  garden: 10,
  lighting: 11,
  chimney_cleaning: 12,
  insurance: 13,
  caretaker: 14,
  antenna_broadband: 15,
  laundry_facilities: 16,
  other: 17,
} as const;
export type OperatingCostCategory = keyof typeof OPERATING_COST_CATEGORIES;

/** Heating and hot water follow HeizkostenV, which this module does not implement. */
const HEATING_CATEGORIES: readonly OperatingCostCategory[] = ["heating", "hot_water", "combined_heating_hot_water"];

/**
 * How a cost is spread over the units.
 * - area: by floor area
 * - units: equal share per unit
 * - persons: by persons and days of occupancy
 * - consumption: by metered consumption per unit
 * - direct: the whole amount belongs to one unit
 */
export type AllocationKey = "area" | "units" | "persons" | "consumption" | "direct";

export interface AreaPeriod {
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  /** Floor area in hundredths of a square metre. */
  readonly areaCentiSqm: bigint;
}

export interface SettlementUnit {
  readonly id: string;
  /** Floor area in hundredths of a square metre (used when `areaPeriods` is not supplied). */
  readonly areaCentiSqm: bigint;
  /** Optional time-versioned floor area segments when area changes mid-period. */
  readonly areaPeriods?: readonly AreaPeriod[];
}

export interface PersonPeriod {
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  readonly persons: number;
}

export interface SettlementOccupancy {
  /** Id of the tenancy. */
  readonly id: string;
  readonly unitId: string;
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  /** Persons living in the unit; used by the `persons` key when `personPeriods` is omitted. */
  readonly persons: number;
  /** Optional time-versioned occupant counts when household size changes mid-period. */
  readonly personPeriods?: readonly PersonPeriod[];
  /** Advance payments made for the settlement period. */
  readonly advancesPaidCents: bigint;
}

export interface CostItem {
  readonly id: string;
  readonly category: OperatingCostCategory;
  /** Total for the whole building. Negative for a refund. */
  readonly amountCents: bigint;
  readonly key: AllocationKey;
  /** For `consumption`: metered consumption per unit id, in the meter's smallest unit. */
  readonly consumptionByUnit?: Readonly<Record<string, bigint>>;
  /** For `consumption` with interim move-out readings: metered consumption per occupancy id. */
  readonly consumptionByOccupancy?: Readonly<Record<string, bigint>>;
  /** Optional vacant-period consumption when `consumptionByOccupancy` is used. */
  readonly vacancyConsumption?: bigint;
  /** For `direct`: the unit that bears the cost. */
  readonly directUnitId?: string;
}

export interface OperatingCostInput {
  /** At most twelve months. */
  readonly period: Period;
  /** All units of the building, including vacant ones. */
  readonly units: readonly SettlementUnit[];
  readonly occupancies: readonly SettlementOccupancy[];
  /** Only costs that may be passed on; anything else must be left out by the caller. */
  readonly costs: readonly CostItem[];
  /**
   * Persons a vacant unit counts as under the `persons` key. There is no
   * default: with 0 the tenants bear the vacancy's share, which is disputed.
   */
  readonly vacancyPersons: number;
}

export interface StatementLine {
  readonly costId: string;
  readonly category: OperatingCostCategory;
  readonly key: AllocationKey;
  readonly shareCents: bigint;
}

export interface OccupancyStatement {
  readonly occupancyId: string;
  readonly unitId: string;
  /** Days of the tenancy inside the settlement period. */
  readonly days: number;
  readonly lines: readonly StatementLine[];
  readonly totalCents: bigint;
  readonly advancesPaidCents: bigint;
  /** Positive: the tenant owes this amount. Negative: the tenant gets it back. */
  readonly balanceCents: bigint;
  /** Share projected to twelve months, per month. A suggestion, not a claim. */
  readonly suggestedMonthlyAdvanceCents: bigint;
}

export interface OperatingCostResult {
  readonly ruleSetId: string;
  readonly periodDays: number;
  /** Last day on which the statement can still reach the tenant in time (§ 556 (3) BGB). */
  readonly deadline: IsoDate;
  readonly statements: readonly OccupancyStatement[];
  /** Shares for vacant days; the landlord bears them. */
  readonly landlord: { readonly lines: readonly { costId: string; shareCents: bigint }[]; readonly totalCents: bigint };
}

/**
 * Settles the operating costs of one building for one period.
 * Every cent of every cost ends up either with a tenancy or with the landlord.
 */
export function settleOperatingCosts(input: OperatingCostInput): OperatingCostResult {
  const { period, units, costs } = input;
  const periodDays = daysInclusive(period);
  const annualDays = toDayNumber(addMonths(period.from, 12)) - toDayNumber(period.from);
  if (toDayNumber(period.to) >= toDayNumber(addMonths(period.from, 12))) {
    throw new RangeError("A settlement period must not be longer than twelve months");
  }
  if (units.length === 0) throw new RangeError("A settlement needs at least one unit");
  const unitById = new Map<string, SettlementUnit>();
  for (const u of units) {
    if (unitById.has(u.id)) throw new RangeError("Unit ids must be unique");
    unitById.set(u.id, u);
  }
  const unitIds = new Set(unitById.keys());
  if (!Number.isInteger(input.vacancyPersons) || input.vacancyPersons < 0) {
    throw new RangeError("vacancyPersons must be a whole number of 0 or more");
  }
  const seenOccupancyIds = new Set<string>();
  for (const o of input.occupancies) {
    if (seenOccupancyIds.has(o.id)) throw new RangeError("Occupancy ids must be unique");
    seenOccupancyIds.add(o.id);
    if (o.to !== null && toDayNumber(o.to) < toDayNumber(o.from)) {
      throw new RangeError(`Tenancy ${o.id} end date must not be before its start date`);
    }
    if (!unitIds.has(o.unitId)) throw new RangeError(`Tenancy ${o.id} refers to unknown unit ${o.unitId}`);
    if (!Number.isInteger(o.persons) || o.persons < 0) throw new RangeError(`Tenancy ${o.id} needs a whole number of persons`);
  }
  if (new Set(costs.map((c) => c.id)).size !== costs.length) throw new RangeError("Cost ids must be unique");

  // Tenancies without a single day in the period are not part of the settlement.
  const occupancies = input.occupancies.filter((o) => overlapDays(period, o) > 0);
  const byUnit = new Map(units.map((u) => [u.id, occupancies.filter((o) => o.unitId === u.id)]));
  const daysOf = new Map(occupancies.map((o) => [o.id, overlapDays(period, o)]));
  // Also validates that tenancies of a unit do not overlap.
  const vacantDays = new Map(units.map((u) => [u.id, splitByOccupancy(0n, period, byUnit.get(u.id)!).vacancy.days]));

  const lines = new Map<string, StatementLine[]>(occupancies.map((o) => [o.id, []]));
  const landlordLines: { costId: string; shareCents: bigint }[] = [];

  for (const cost of costs) {
    if (HEATING_CATEGORIES.includes(cost.category) && cost.key !== "direct") {
      throw new RangeError(`Cost ${cost.id}: heating and hot water can only be taken over per unit from a heating cost statement (key "direct")`);
    }
    let landlordShare = 0n;
    const add = (occupancyId: string, shareCents: bigint) =>
      lines.get(occupancyId)!.push({ costId: cost.id, category: cost.category, key: cost.key, shareCents });

    if (cost.key === "persons") {
      const weights = [
        ...occupancies.map((o) => occupancyPersonDays(period, o)),
        ...units.map((u) => BigInt(input.vacancyPersons) * BigInt(vacantDays.get(u.id)!)),
      ];
      const shares = allocateOrExplain(cost, weights);
      occupancies.forEach((o, i) => add(o.id, shares[i]!));
      landlordShare = shares.slice(occupancies.length).reduce((a, b) => a + b, 0n);
    } else if (cost.key === "consumption" && cost.consumptionByOccupancy) {
      for (const id of Object.keys(cost.consumptionByOccupancy)) {
        if (!daysOf.has(id)) throw new RangeError(`Cost ${cost.id} has consumption for unknown or inactive occupancy ${id}`);
      }
      const occWeights = occupancies.map((o) => {
        const value = cost.consumptionByOccupancy![o.id];
        if (value === undefined) throw new RangeError(`Cost ${cost.id} has no consumption for occupancy ${o.id}`);
        return value;
      });
      const vacWeight = cost.vacancyConsumption ?? 0n;
      const shares = allocateOrExplain(cost, [...occWeights, vacWeight]);
      occupancies.forEach((o, i) => add(o.id, shares[i]!));
      landlordShare = shares[occupancies.length]!;
    } else if (cost.key === "area" && units.some((u) => u.areaPeriods && u.areaPeriods.length > 0)) {
      const occAreaById = new Map<string, bigint>();
      const occWeights = occupancies.map((o) => {
        const u = unitById.get(o.unitId)!;
        const w = areaDaysForRange(period, o, u, cost.id);
        occAreaById.set(o.id, w);
        return w;
      });
      const unitVacantWeights = units.map((u) => {
        const unitTotal = areaDaysForRange(period, period, u, cost.id);
        const unitOccSum = byUnit.get(u.id)!.reduce((sum, o) => sum + occAreaById.get(o.id)!, 0n);
        return unitTotal - unitOccSum;
      });
      const shares = allocateOrExplain(cost, [...occWeights, ...unitVacantWeights]);
      occupancies.forEach((o, i) => add(o.id, shares[i]!));
      landlordShare = shares.slice(occupancies.length).reduce((a, b) => a + b, 0n);
    } else {
      const unitShares = allocateOrExplain(cost, unitWeights(cost, units, unitIds));
      units.forEach((unit, i) => {
        const split = splitByOccupancy(unitShares[i]!, period, byUnit.get(unit.id)!);
        for (const share of split.shares) add(share.id, share.amountCents);
        landlordShare += split.vacancy.amountCents;
      });
    }
    landlordLines.push({ costId: cost.id, shareCents: landlordShare });
  }

  const statements = occupancies.map((o): OccupancyStatement => {
    const own = lines.get(o.id)!;
    const totalCents = own.reduce((sum, line) => sum + line.shareCents, 0n);
    const days = daysOf.get(o.id)!;
    return {
      occupancyId: o.id,
      unitId: o.unitId,
      days,
      lines: own,
      totalCents,
      advancesPaidCents: o.advancesPaidCents,
      balanceCents: totalCents - o.advancesPaidCents,
      suggestedMonthlyAdvanceCents: suggestAdvance(totalCents, days, annualDays),
    };
  });

  return {
    ruleSetId: resolveRuleSet("DE", period.from).id,
    periodDays,
    deadline: settlementDeadline(period.to),
    statements,
    landlord: { lines: landlordLines, totalCents: landlordLines.reduce((sum, line) => sum + line.shareCents, 0n) },
  };
}

function unitWeights(cost: CostItem, units: readonly SettlementUnit[], unitIds: ReadonlySet<string>): bigint[] {
  switch (cost.key) {
    case "area":
      return units.map((u) => {
        if (u.areaCentiSqm <= 0n) throw new RangeError(`Unit ${u.id} has no area, needed for cost ${cost.id}`);
        return u.areaCentiSqm;
      });
    case "units":
      return units.map(() => 1n);
    case "consumption": {
      const consumption = cost.consumptionByUnit;
      if (!consumption) throw new RangeError(`Cost ${cost.id} needs consumption per unit`);
      for (const id of Object.keys(consumption)) {
        if (!unitIds.has(id)) throw new RangeError(`Cost ${cost.id} has consumption for unknown unit ${id}`);
      }
      return units.map((u) => {
        const value = consumption[u.id];
        if (value === undefined) throw new RangeError(`Cost ${cost.id} has no consumption for unit ${u.id}`);
        return value;
      });
    }
    case "direct":
      if (!cost.directUnitId || !unitIds.has(cost.directUnitId)) throw new RangeError(`Cost ${cost.id} needs the unit it belongs to`);
      return units.map((u) => (u.id === cost.directUnitId ? 1n : 0n));
    case "persons":
      throw new Error("unreachable");
  }
}

function allocateOrExplain(cost: CostItem, weights: readonly bigint[]): bigint[] {
  if (weights.every((w) => w === 0n)) {
    throw new RangeError(`Cost ${cost.id} cannot be spread by "${cost.key}": all weights are zero`);
  }
  return allocate(cost.amountCents, weights);
}

function intersectRange(a: Period, b: { from: IsoDate; to: IsoDate | null }): Period | null {
  const start = Math.max(toDayNumber(a.from), toDayNumber(b.from));
  const end = Math.min(toDayNumber(a.to), b.to === null ? Infinity : toDayNumber(b.to));
  if (end < start) return null;
  const from = start === toDayNumber(a.from) ? a.from : b.from;
  const to = end === toDayNumber(a.to) ? a.to : b.to!;
  return { from, to };
}

/**
 * Clips time-versioned segments to `active`, validates that every segment has
 * `from <= to`, and verifies that clipped segments partition `active` with
 * zero gaps and zero overlaps. Returns the weighted sum of `value * days`.
 */
function sumExactPartition<T extends { readonly from: IsoDate; readonly to: IsoDate | null }>(
  active: Period,
  segments: readonly T[],
  valueOf: (seg: T) => bigint,
  label: string,
): bigint {
  const activeStart = toDayNumber(active.from);
  const activeEnd = toDayNumber(active.to);
  const clipped: { start: number; end: number; value: bigint }[] = [];
  for (const seg of segments) {
    const segStart = toDayNumber(seg.from);
    const segEnd = seg.to === null ? Infinity : toDayNumber(seg.to);
    if (segEnd < segStart) throw new RangeError(`${label} has an inverted date range`);
    const value = valueOf(seg);
    const start = Math.max(activeStart, segStart);
    const end = Math.min(activeEnd, segEnd);
    if (end >= start) clipped.push({ start, end, value });
  }
  clipped.sort((a, b) => a.start - b.start || a.end - b.end);
  let cursor = activeStart;
  let sum = 0n;
  for (const seg of clipped) {
    if (seg.start < cursor) throw new RangeError(`${label} has overlapping segments`);
    if (seg.start > cursor) throw new RangeError(`${label} has a gap covering ${cursor}..${seg.start - 1}`);
    const days = seg.end - seg.start + 1;
    sum += seg.value * BigInt(days);
    cursor = seg.end + 1;
  }
  if (cursor !== activeEnd + 1) {
    throw new RangeError(`${label} does not cover the full active period`);
  }
  return sum;
}

function occupancyPersonDays(period: Period, o: SettlementOccupancy): bigint {
  const active = intersectRange(period, o);
  if (!active) return 0n;
  if (!o.personPeriods || o.personPeriods.length === 0) {
    return BigInt(o.persons) * BigInt(daysInclusive(active));
  }
  return sumExactPartition(
    active,
    o.personPeriods,
    (seg) => {
      if (!Number.isInteger(seg.persons) || seg.persons < 0) throw new RangeError(`Tenancy ${o.id} has invalid person period count`);
      return BigInt(seg.persons);
    },
    `Tenancy ${o.id} personPeriods`,
  );
}

function areaDaysForRange(period: Period, target: { from: IsoDate; to: IsoDate | null }, unit: SettlementUnit, costId: string): bigint {
  const active = intersectRange(period, target);
  if (!active) return 0n;
  const activeDays = daysInclusive(active);
  if (!unit.areaPeriods || unit.areaPeriods.length === 0) {
    if (unit.areaCentiSqm <= 0n) throw new RangeError(`Unit ${unit.id} has no area, needed for cost ${costId}`);
    return unit.areaCentiSqm * BigInt(activeDays);
  }
  return sumExactPartition(
    active,
    unit.areaPeriods,
    (seg) => {
      if (seg.areaCentiSqm <= 0n) throw new RangeError(`Unit ${unit.id} has non-positive area segment, needed for cost ${costId}`);
      return seg.areaCentiSqm;
    },
    `Unit ${unit.id} areaPeriods (cost ${costId})`,
  );
}

/** Share projected to a full 12-month year, divided by twelve, rounded half up; never negative. */
function suggestAdvance(totalCents: bigint, days: number, annualDays: number): bigint {
  if (totalCents <= 0n) return 0n;
  const numerator = totalCents * BigInt(annualDays);
  const denominator = BigInt(days) * 12n;
  return (numerator * 2n + denominator) / (denominator * 2n);
}
