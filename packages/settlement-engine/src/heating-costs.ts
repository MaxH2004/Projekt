import { allocate } from "./allocation.js";
import { splitByOccupancy } from "./occupancy.js";
import { addMonths, daysInclusive, overlapDays, settlementDeadline, toDayNumber, type IsoDate, type Period } from "./period.js";
import { splitCo2Costs, type Co2BuildingType, type Co2Restriction, type Co2SplitResult } from "./rules/de/co2-cost-split.js";
import { splitByDegreeDays } from "./rules/de/degree-days.js";
import { resolveRuleSet } from "./rules/index.js";

/**
 * Heating and hot water cost settlement according to HeizkostenV §§ 7, 8, 9, 12
 * and CO2KostAufG §§ 5, 6, 9. See docs/domain-rules/heating-and-co2.md.
 */

export type CombinedSeparationInput =
  | {
      readonly method: "heat_meter";
      /** Total heat energy supplied in kWh. */
      readonly totalHeatKwh: bigint;
      /** Heat energy measured by the hot water heat meter in kWh. */
      readonly hotWaterHeatKwh: bigint;
    }
  | {
      readonly method: "volume_formula";
      /** Total heat energy supplied in kWh. */
      readonly totalHeatKwh: bigint;
      /** Hot water volume V in milli-m³ (1 m³ = 1000). */
      readonly hotWaterVolumeM3Milli: bigint;
      /** Measured average hot water temperature tw in °C (§ 9 (2) defaults to 60 °C). */
      readonly hotWaterTempC?: number;
    }
  | {
      readonly method: "area_formula";
      /** Total heat energy supplied in kWh. */
      readonly totalHeatKwh: bigint;
      /** Total living area in centi-m² (1 m² = 100); § 9 (2) sentence 4 uses 32 kWh/m². */
      readonly totalAreaCentiSqm: bigint;
    };

export interface CombinedSeparationResult {
  readonly heatingCostCents: bigint;
  readonly hotWaterCostCents: bigint;
  /** Heat energy attributed to hot water in Wh (milli-kWh). */
  readonly hotWaterHeatWh: bigint;
  /** Heat energy attributed to space heating in Wh (milli-kWh). */
  readonly heatingHeatWh: bigint;
}

/**
 * Separates combined heating and hot water costs under § 9 HeizkostenV.
 * Exact scaled integer arithmetic (Wh = 1000 × kWh).
 */
export function separateCombinedHeat(
  totalCostCents: bigint,
  input: CombinedSeparationInput,
  periodScale?: { readonly periodDays: number; readonly annualDays: number },
): CombinedSeparationResult {
  if (totalCostCents < 0n) throw new RangeError("totalCostCents must not be negative");
  if (input.totalHeatKwh <= 0n) throw new RangeError("totalHeatKwh must be positive");
  const totalWh = input.totalHeatKwh * 1000n;

  let hotWaterWh: bigint;
  if (input.method === "heat_meter") {
    if (input.hotWaterHeatKwh < 0n) throw new RangeError("hotWaterHeatKwh must not be negative");
    if (input.hotWaterHeatKwh > input.totalHeatKwh) throw new RangeError("hotWaterHeatKwh must not exceed totalHeatKwh");
    hotWaterWh = input.hotWaterHeatKwh * 1000n;
  } else if (input.method === "volume_formula") {
    if (input.hotWaterVolumeM3Milli < 0n) throw new RangeError("hotWaterVolumeM3Milli must not be negative");
    const tw = input.hotWaterTempC ?? 60;
    if (!Number.isFinite(tw) || tw < 11 || tw > 100) throw new RangeError("hotWaterTempC must be between 11 and 100 °C");
    // Q = 2.5 * V * (tw - 10) kWh -> in Wh: (5 * V_milli * deltaTempTenths) / 20, rounded half up.
    const deltaTempTenths = BigInt(Math.round((tw - 10) * 10));
    hotWaterWh = (input.hotWaterVolumeM3Milli * deltaTempTenths * 5n + 10n) / 20n;
  } else {
    if (input.totalAreaCentiSqm <= 0n) throw new RangeError("totalAreaCentiSqm must be positive");
    // Q = 32 kWh/m²/a * A = 320 * areaCentiSqm Wh/a, prorated when period < 12 months.
    const annualWh = input.totalAreaCentiSqm * 320n;
    if (periodScale && periodScale.periodDays !== periodScale.annualDays) {
      const p = BigInt(periodScale.periodDays);
      const a = BigInt(periodScale.annualDays);
      hotWaterWh = (annualWh * p * 2n + a) / (a * 2n);
    } else {
      hotWaterWh = annualWh;
    }
  }

  if (hotWaterWh > totalWh) hotWaterWh = totalWh;
  const heatingWh = totalWh - hotWaterWh;
  const [heatingCostCents, hotWaterCostCents] = allocate(totalCostCents, [heatingWh, hotWaterWh]);
  return { heatingCostCents: heatingCostCents!, hotWaterCostCents: hotWaterCostCents!, hotWaterHeatWh: hotWaterWh, heatingHeatWh: heatingWh };
}

export type HeatingReductionPercent = 0 | 3 | 6 | 15;

export interface HeatingUnit {
  readonly id: string;
  readonly areaCentiSqm: bigint;
}

export interface HeatingOccupancy {
  readonly id: string;
  readonly unitId: string;
  readonly from: IsoDate;
  readonly to: IsoDate | null;
  readonly advancesPaidCents: bigint;
  /** Optional § 12 (1) HeizkostenV tenant reduction right (0, 3, 6 or 15%). */
  readonly reductionPercent?: HeatingReductionPercent;
}

export interface HeatingCostInput {
  readonly period: Period;
  readonly units: readonly HeatingUnit[];
  readonly occupancies: readonly HeatingOccupancy[];
  /** Separate space heating costs (in cents), if not using a combined system. */
  readonly heatingCostCents?: bigint;
  /** Separate hot water costs (in cents), if not using a combined system. */
  readonly hotWaterCostCents?: bigint;
  /** Combined heating + hot water costs (in cents), separated via `combinedSeparation`. */
  readonly combinedCostCents?: bigint;
  readonly combinedSeparation?: CombinedSeparationInput;
  /** 50..70% consumption share under § 7 (1) HeizkostenV. */
  readonly heatingConsumptionSharePercent: number;
  /** 50..70% consumption share under § 8 (1) HeizkostenV. */
  readonly hotWaterConsumptionSharePercent?: number;
  /** § 7 (1) sentence 2 HeizkostenV: mandatory 70/30 when building fails 1994 insulation standard. */
  readonly pre1994UninsulatedOilGas?: boolean;
  /** Metered heating consumption per unit or per occupancy (for interim move-out readings). */
  readonly heatingConsumptionByUnit?: Readonly<Record<string, bigint>>;
  readonly heatingConsumptionByOccupancy?: Readonly<Record<string, bigint>>;
  /** Optional vacant-period heating consumption when `heatingConsumptionByOccupancy` is used. */
  readonly heatingVacancyConsumption?: bigint;
  /** Metered hot water consumption per unit or per occupancy. */
  readonly hotWaterConsumptionByUnit?: Readonly<Record<string, bigint>>;
  readonly hotWaterConsumptionByOccupancy?: Readonly<Record<string, bigint>>;
  /** Optional vacant-period hot water consumption when `hotWaterConsumptionByOccupancy` is used. */
  readonly hotWaterVacancyConsumption?: bigint;
  /** How space-heating base costs are split on mid-period tenant change (§ 9b (2) HeizkostenV). Default: "calendar_days". */
  readonly heatingBaseProration?: "calendar_days" | "degree_days";
  /** Optional CO2KostAufG inputs; landlord share is deducted before allocating tenant costs. */
  readonly co2?: {
    readonly co2CostCents: bigint;
    readonly totalCo2Grams: bigint;
    readonly restriction?: Co2Restriction;
    readonly buildingType?: Co2BuildingType;
  };
}

export interface HeatingStatement {
  readonly occupancyId: string;
  readonly unitId: string;
  readonly days: number;
  readonly heatingBaseCents: bigint;
  readonly heatingConsumptionCents: bigint;
  readonly hotWaterBaseCents: bigint;
  readonly hotWaterConsumptionCents: bigint;
  /** § 12 HeizkostenV reduction credited back to tenant (borne by landlord). */
  readonly reductionCents: bigint;
  readonly totalCents: bigint;
  readonly advancesPaidCents: bigint;
  readonly balanceCents: bigint;
}

export interface HeatingCostResult {
  readonly ruleSetId: string;
  readonly periodDays: number;
  readonly deadline: IsoDate;
  readonly heatingTotalCents: bigint;
  readonly hotWaterTotalCents: bigint;
  readonly co2: Co2SplitResult | null;
  readonly statements: readonly HeatingStatement[];
  readonly landlord: {
    readonly co2ShareCents: bigint;
    readonly vacancyCents: bigint;
    readonly reductionCents: bigint;
    readonly totalCents: bigint;
  };
}

function validateConsumptionPercent(value: number, label: string, mandatory70 = false): void {
  if (!Number.isInteger(value) || value < 50 || value > 70) {
    throw new RangeError(`${label} must be an integer between 50 and 70 (§§ 7, 8 HeizkostenV)`);
  }
  if (mandatory70 && value !== 70) {
    throw new RangeError(`${label} must be 70% for pre-1994 uninsulated oil/gas buildings (§ 7 (1) sentence 2 HeizkostenV)`);
  }
}

const VALID_REDUCTION_PERCENTS = new Set<number>([0, 3, 6, 15]);

export function settleHeatingCosts(input: HeatingCostInput): HeatingCostResult {
  const { period, units } = input;
  const periodDays = daysInclusive(period);
  const annualDays = toDayNumber(addMonths(period.from, 12)) - toDayNumber(period.from);
  if (toDayNumber(period.to) >= toDayNumber(addMonths(period.from, 12))) {
    throw new RangeError("A settlement period must not be longer than twelve months");
  }
  if (units.length === 0) throw new RangeError("A heating settlement needs at least one unit");
  const unitIds = new Set<string>();
  const totalAreaCentiSqm = units.reduce((sum, u) => {
    if (unitIds.has(u.id)) throw new RangeError("Unit ids must be unique");
    unitIds.add(u.id);
    if (u.areaCentiSqm <= 0n) throw new RangeError(`Unit ${u.id} requires positive living area`);
    return sum + u.areaCentiSqm;
  }, 0n);

  const seenOccIds = new Set<string>();
  for (const o of input.occupancies) {
    if (seenOccIds.has(o.id)) throw new RangeError("Occupancy ids must be unique");
    seenOccIds.add(o.id);
    if (o.to !== null && toDayNumber(o.to) < toDayNumber(o.from)) {
      throw new RangeError(`Tenancy ${o.id} end date must not be before its start date`);
    }
    if (!unitIds.has(o.unitId)) throw new RangeError(`Tenancy ${o.id} refers to unknown unit ${o.unitId}`);
    if (o.reductionPercent !== undefined && !VALID_REDUCTION_PERCENTS.has(o.reductionPercent)) {
      throw new RangeError(`Tenancy ${o.id} reductionPercent must be 0, 3, 6, or 15`);
    }
  }

  validateConsumptionPercent(input.heatingConsumptionSharePercent, "heatingConsumptionSharePercent", input.pre1994UninsulatedOilGas);
  const hwPct = input.hotWaterConsumptionSharePercent ?? input.heatingConsumptionSharePercent;
  validateConsumptionPercent(hwPct, "hotWaterConsumptionSharePercent", false);

  const occupancies = input.occupancies.filter((o) => overlapDays(period, o) > 0);
  const byUnit = new Map(units.map((u) => [u.id, occupancies.filter((o) => o.unitId === u.id)]));
  const daysOf = new Map(occupancies.map((o) => [o.id, overlapDays(period, o)]));
  // Upfront overlap validation per unit even when total costs are zero.
  for (const u of units) splitByOccupancy(0n, period, byUnit.get(u.id)!);

  // § 5 (1) CO2KostAufG uses annual emissions (kg CO2/m²/a); annualize for sub-year periods.
  if (input.co2 && input.co2.totalCo2Grams < 0n) throw new RangeError("totalCo2Grams must not be negative");
  const annualizedCo2Grams =
    input.co2 && periodDays !== annualDays
      ? (input.co2.totalCo2Grams * BigInt(annualDays) * 2n + BigInt(periodDays)) / (BigInt(periodDays) * 2n)
      : input.co2?.totalCo2Grams;
  const co2Result = input.co2
    ? splitCo2Costs({
        co2CostCents: input.co2.co2CostCents,
        totalCo2Grams: annualizedCo2Grams!,
        totalAreaCentiSqm,
        restriction: input.co2.restriction,
        buildingType: input.co2.buildingType,
      })
    : null;
  const co2Landlord = co2Result?.landlordShareCents ?? 0n;

  const rawHeat = input.heatingCostCents ?? 0n;
  const rawHw = input.hotWaterCostCents ?? 0n;
  if (rawHeat < 0n || rawHw < 0n) throw new RangeError("Heating/hot water costs must not be negative");

  let heatingTotalCents: bigint;
  let hotWaterTotalCents: bigint;
  if (input.combinedCostCents !== undefined) {
    if (input.combinedCostCents < 0n) throw new RangeError("combinedCostCents must not be negative");
    if (!input.combinedSeparation) throw new RangeError("combinedSeparation is required when combinedCostCents is provided");
    const grandTotal = input.combinedCostCents + rawHeat + rawHw;
    if (co2Landlord > grandTotal) throw new RangeError("CO2 landlord share exceeds total heating and hot water costs");
    const co2FromCombined = co2Landlord <= input.combinedCostCents ? co2Landlord : input.combinedCostCents;
    const co2Overflow = co2Landlord - co2FromCombined;
    const sep = separateCombinedHeat(input.combinedCostCents - co2FromCombined, input.combinedSeparation, { periodDays, annualDays });
    let addHeat = rawHeat;
    let addHw = rawHw;
    if (co2Overflow > 0n && rawHeat + rawHw > 0n) {
      const [dedHeat, dedHw] = allocate(co2Overflow, [rawHeat, rawHw]);
      addHeat -= dedHeat!;
      addHw -= dedHw!;
    }
    heatingTotalCents = sep.heatingCostCents + addHeat;
    hotWaterTotalCents = sep.hotWaterCostCents + addHw;
  } else {
    if (co2Landlord > rawHeat + rawHw) throw new RangeError("CO2 landlord share exceeds total heating and hot water costs");
    // Deduct landlord CO2 share proportionally from heating and hot water when separate.
    if (co2Landlord > 0n && rawHeat + rawHw > 0n) {
      const [dedHeat, dedHw] = allocate(co2Landlord, [rawHeat, rawHw]);
      heatingTotalCents = rawHeat - dedHeat!;
      hotWaterTotalCents = rawHw - dedHw!;
    } else {
      heatingTotalCents = rawHeat;
      hotWaterTotalCents = rawHw;
    }
  }

  const useDegreeDays = input.heatingBaseProration === "degree_days";
  const distributeCost = (
    total: bigint,
    consumptionPct: number,
    byUnitConsumption: Readonly<Record<string, bigint>> | undefined,
    byOccConsumption: Readonly<Record<string, bigint>> | undefined,
    vacancyConsumption: bigint | undefined,
    label: string,
    splitUnitShare: typeof splitByOccupancy,
  ): { base: Map<string, bigint>; cons: Map<string, bigint>; vacancy: bigint } => {
    const base = new Map<string, bigint>(occupancies.map((o) => [o.id, 0n]));
    const cons = new Map<string, bigint>(occupancies.map((o) => [o.id, 0n]));
    if (total === 0n) return { base, cons, vacancy: 0n };

    const [consPool, basePool] = allocate(total, [BigInt(consumptionPct), BigInt(100 - consumptionPct)]);
    let vacancy = 0n;

    // 1. Base share (30–50%) by living area, split across unit occupancies by calendar days or VDI 2067 degree-days.
    const unitBaseShares = allocate(basePool!, units.map((u) => u.areaCentiSqm));
    units.forEach((u, idx) => {
      const split = splitUnitShare(unitBaseShares[idx]!, period, byUnit.get(u.id)!);
      for (const s of split.shares) base.set(s.id, s.amountCents);
      vacancy += split.vacancy.amountCents;
    });

    // 2. Consumption share (50–70%) by interim occupancy readings or unit readings.
    if (byOccConsumption) {
      for (const id of Object.keys(byOccConsumption)) {
        if (!daysOf.has(id)) throw new RangeError(`${label}: consumption provided for unknown or inactive occupancy ${id}`);
      }
      const weights = occupancies.map((o) => {
        const v = byOccConsumption[o.id];
        if (v === undefined || v < 0n) throw new RangeError(`${label}: missing consumption for occupancy ${o.id}`);
        return v;
      });
      const vacWeight = vacancyConsumption ?? 0n;
      if (vacWeight < 0n) throw new RangeError(`${label}: vacancy consumption must not be negative`);
      const allWeights = [...weights, vacWeight];
      if (allWeights.every((w) => w === 0n)) throw new RangeError(`${label}: all consumption weights are zero`);
      const shares = allocate(consPool!, allWeights);
      occupancies.forEach((o, idx) => cons.set(o.id, shares[idx]!));
      vacancy += shares[occupancies.length]!;
    } else if (byUnitConsumption) {
      for (const id of Object.keys(byUnitConsumption)) {
        if (!unitIds.has(id)) throw new RangeError(`${label}: consumption provided for unknown unit ${id}`);
      }
      const weights = units.map((u) => {
        const v = byUnitConsumption[u.id];
        if (v === undefined || v < 0n) throw new RangeError(`${label}: missing consumption for unit ${u.id}`);
        return v;
      });
      if (weights.every((w) => w === 0n)) throw new RangeError(`${label}: all consumption weights are zero`);
      const unitShares = allocate(consPool!, weights);
      units.forEach((u, idx) => {
        const split = splitUnitShare(unitShares[idx]!, period, byUnit.get(u.id)!);
        for (const s of split.shares) cons.set(s.id, s.amountCents);
        vacancy += split.vacancy.amountCents;
      });
    } else {
      throw new RangeError(`${label}: consumption readings by occupancy or unit are required`);
    }

    return { base, cons, vacancy };
  };

  const heatDist = distributeCost(
    heatingTotalCents,
    input.heatingConsumptionSharePercent,
    input.heatingConsumptionByUnit,
    input.heatingConsumptionByOccupancy,
    input.heatingVacancyConsumption,
    "heating",
    useDegreeDays ? splitByDegreeDays : splitByOccupancy,
  );
  const hwDist = distributeCost(
    hotWaterTotalCents,
    hwPct,
    input.hotWaterConsumptionByUnit,
    input.hotWaterConsumptionByOccupancy,
    input.hotWaterVacancyConsumption,
    "hotWater",
    splitByOccupancy,
  );

  let landlordReduction = 0n;
  const statements = occupancies.map((o): HeatingStatement => {
    const heatingBaseCents = heatDist.base.get(o.id) ?? 0n;
    const heatingConsumptionCents = heatDist.cons.get(o.id) ?? 0n;
    const hotWaterBaseCents = hwDist.base.get(o.id) ?? 0n;
    const hotWaterConsumptionCents = hwDist.cons.get(o.id) ?? 0n;
    const gross = heatingBaseCents + heatingConsumptionCents + hotWaterBaseCents + hotWaterConsumptionCents;
    const redPct = o.reductionPercent ?? 0;
    const reductionCents = redPct > 0 ? (gross * BigInt(redPct) * 2n + 100n) / 200n : 0n;
    landlordReduction += reductionCents;
    const totalCents = gross - reductionCents;
    return {
      occupancyId: o.id,
      unitId: o.unitId,
      days: daysOf.get(o.id)!,
      heatingBaseCents,
      heatingConsumptionCents,
      hotWaterBaseCents,
      hotWaterConsumptionCents,
      reductionCents,
      totalCents,
      advancesPaidCents: o.advancesPaidCents,
      balanceCents: totalCents - o.advancesPaidCents,
    };
  });

  const vacancyCents = heatDist.vacancy + hwDist.vacancy;
  return {
    ruleSetId: resolveRuleSet("DE", period.from).id,
    periodDays,
    deadline: settlementDeadline(period.to),
    heatingTotalCents,
    hotWaterTotalCents,
    co2: co2Result,
    statements,
    landlord: {
      co2ShareCents: co2Landlord,
      vacancyCents,
      reductionCents: landlordReduction,
      totalCents: co2Landlord + vacancyCents + landlordReduction,
    },
  };
}
