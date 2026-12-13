import type { OperatingCostCategoryKey, SettlementConfig, SettlementResult, ShareBasis } from "@hv/contracts";
import {
  overlapDays,
  settleOperatingCosts,
  type AreaPeriod,
  type CostItem,
  type OperatingCostInput,
  type PersonPeriod,
} from "@hv/settlement-engine";
import { ApiError } from "../../common/api-error.js";
import { defaultMeterKind, type MeterKind } from "./meter-consumption.js";

/** What the database holds for one property and period, before the user's choices. */
export interface SettlementData {
  readonly from: string;
  readonly to: string;
  readonly units: readonly {
    readonly id: string;
    readonly areaCentiSqm: number | null;
    /** Present when area covers all days of the period via multiple versions (mid-period change). */
    readonly areaPeriods?: readonly AreaPeriod[];
  }[];
  readonly tenancies: readonly {
    readonly id: string;
    readonly unitId: string;
    readonly from: string;
    readonly to: string | null;
    readonly advancesPaidCents: bigint;
    /** Optional starting occupant count (used to detect explicit user overrides vs DB history). */
    readonly tenantCount?: number;
    /** Present when recorded occupant history covers all active days via multiple segments. */
    readonly personPeriods?: readonly PersonPeriod[];
  }[];
  /** Allocable costs per category, heating already left out. */
  readonly costs: readonly {
    readonly category: OperatingCostCategoryKey;
    readonly amountCents: bigint;
    readonly section35aHouseholdCents?: bigint;
    readonly section35aCraftsmanCents?: bigint;
  }[];
  /** Metered consumption in milli-units per meter kind and unit id for the period. */
  readonly consumptionByMeterKind?: ReadonlyMap<MeterKind, Readonly<Record<string, bigint>>>;
}

/**
 * Checks the user's choices against the data, runs the engine and adds for
 * every share how it was derived. All calculation happens in the engine; this
 * only prepares its input and explains its output.
 */
export function settle(data: SettlementData, config: SettlementConfig): { input: OperatingCostInput; result: SettlementResult } {
  const period = { from: data.from, to: data.to };
  const tenancies = data.tenancies.filter((t) => overlapDays(period, t) > 0);
  if (data.costs.length === 0 || tenancies.length === 0) throw new ApiError("settlement_nothing_to_settle");

  const unitIds = new Set(data.units.map((u) => u.id));
  const costs: CostItem[] = data.costs.map((cost) => {
    const choice = config.keys[cost.category];
    if (!choice) throw new ApiError("settlement_key_missing", [`keys.${cost.category}`]);
    if (choice.key === "area") {
      const missing = data.units.filter((u) => u.areaCentiSqm === null).map((u) => `units.${u.id}`);
      if (missing.length) throw new ApiError("settlement_unit_area", missing);
    }
    if (choice.key === "direct" && (!choice.directUnitId || !unitIds.has(choice.directUnitId))) {
      throw new ApiError("settlement_key_missing", [`keys.${cost.category}.directUnitId`]);
    }
    let consumptionByUnit: Record<string, bigint> | undefined;
    if (choice.key === "consumption") {
      const meterKind = choice.meterKind ?? defaultMeterKind(cost.category);
      const raw = meterKind ? data.consumptionByMeterKind?.get(meterKind) : undefined;
      if (!raw || data.units.some((u) => raw[u.id] === undefined)) {
        throw new ApiError("settlement_key_missing", [`keys.${cost.category}`]);
      }
      const total = data.units.reduce((sum, u) => sum + raw[u.id]!, 0n);
      if (total <= 0n) throw new ApiError("settlement_key_missing", [`keys.${cost.category}`]);
      consumptionByUnit = Object.fromEntries(data.units.map((u) => [u.id, raw[u.id]!]));
    }
    return {
      id: cost.category,
      category: cost.category,
      amountCents: cost.amountCents,
      key: choice.key,
      ...(choice.key === "direct" ? { directUnitId: choice.directUnitId! } : {}),
      ...(consumptionByUnit ? { consumptionByUnit } : {}),
    };
  });

  const usesPersons = costs.some((c) => c.key === "persons");
  if (usesPersons) {
    const missing = tenancies.filter((t) => config.personsByTenancy[t.id] === undefined).map((t) => `personsByTenancy.${t.id}`);
    if (config.vacancyPersons === null || config.vacancyPersons === undefined) missing.push("vacancyPersons");
    if (missing.length) throw new ApiError("settlement_persons_missing", missing);
  }

  const input: OperatingCostInput = {
    period,
    units: data.units.map((u) => ({
      id: u.id,
      areaCentiSqm: BigInt(u.areaCentiSqm ?? 0),
      ...(u.areaPeriods && u.areaPeriods.length > 1 ? { areaPeriods: u.areaPeriods } : {}),
    })),
    occupancies: tenancies.map((t) => {
      const configuredPersons = usesPersons ? config.personsByTenancy[t.id]! : 0;
      const usePersonHistory =
        usesPersons &&
        t.personPeriods !== undefined &&
        t.personPeriods.length > 1 &&
        (t.tenantCount === undefined || configuredPersons === t.tenantCount);
      return {
        id: t.id,
        unitId: t.unitId,
        from: t.from,
        to: t.to,
        persons: configuredPersons,
        ...(usePersonHistory ? { personPeriods: t.personPeriods } : {}),
        advancesPaidCents: t.advancesPaidCents,
      };
    }),
    costs,
    vacancyPersons: usesPersons ? config.vacancyPersons! : 0,
  };

  // Weights for the explanation, matching the engine.
  const daysOf = new Map(tenancies.map((t) => [t.id, overlapDays(period, t)]));
  const periodDays = overlapDays(period, period);
  const totalArea = data.units.reduce((sum, u) => sum + (u.areaCentiSqm ?? 0), 0);
  const personDays = (t: (typeof tenancies)[number]) => {
    const occ = input.occupancies.find((o) => o.id === t.id)!;
    if (occ.personPeriods && occ.personPeriods.length > 0) {
      const activeFrom = t.from > period.from ? t.from : period.from;
      const activeTo = t.to !== null && t.to < period.to ? t.to : period.to;
      return occ.personPeriods.reduce((sum, seg) => sum + seg.persons * overlapDays({ from: activeFrom, to: activeTo }, seg), 0);
    }
    return occ.persons * daysOf.get(t.id)!;
  };
  const vacantDays = data.units.map((u) => periodDays - tenancies.filter((t) => t.unitId === u.id).reduce((sum, t) => sum + daysOf.get(t.id)!, 0));
  const totalPersonDays = tenancies.reduce((sum, t) => sum + personDays(t), 0) + vacantDays.reduce((sum, d) => sum + d * input.vacancyPersons, 0);
  if (usesPersons && totalPersonDays === 0) throw new ApiError("settlement_persons_missing", ["personsByTenancy"]);

  const engine = settleOperatingCosts(input);

  // Split § 35a EStG labour costs using the exact same keys and rounding rules as the underlying operating costs.
  const section35aCosts: CostItem[] = [];
  for (const dataCost of data.costs) {
    const costItem = costs.find((c) => c.category === dataCost.category)!;
    if ((dataCost.section35aHouseholdCents ?? 0n) > 0n) {
      section35aCosts.push({ ...costItem, id: `${dataCost.category}::household`, amountCents: dataCost.section35aHouseholdCents! });
    }
    if ((dataCost.section35aCraftsmanCents ?? 0n) > 0n) {
      section35aCosts.push({ ...costItem, id: `${dataCost.category}::craftsman`, amountCents: dataCost.section35aCraftsmanCents! });
    }
  }
  const section35aResult = section35aCosts.length > 0 ? settleOperatingCosts({ ...input, costs: section35aCosts }) : null;
  const section35aByTenancy = new Map(section35aResult?.statements.map((st) => [st.occupancyId, st]) ?? []);

  const basis = (cost: CostItem, tenancy: (typeof tenancies)[number]): ShareBasis => {
    const days = daysOf.get(tenancy.id)!;
    const unit = data.units.find((u) => u.id === tenancy.unitId)!;
    switch (cost.key) {
      case "area": {
        let ownArea = unit.areaCentiSqm!;
        if (unit.areaPeriods && unit.areaPeriods.length > 1 && days > 0) {
          const activeFrom = tenancy.from > period.from ? tenancy.from : period.from;
          const activeTo = tenancy.to !== null && tenancy.to < period.to ? tenancy.to : period.to;
          const areaDays = unit.areaPeriods.reduce((sum, seg) => sum + seg.areaCentiSqm * BigInt(overlapDays({ from: activeFrom, to: activeTo }, seg)), 0n);
          ownArea = Number((areaDays * 2n + BigInt(days)) / (BigInt(days) * 2n));
        }
        return { key: "area", ownWeight: ownArea, totalWeight: totalArea, days, periodDays };
      }
      case "units":
        return { key: "units", ownWeight: 1, totalWeight: data.units.length, days, periodDays };
      case "persons":
        return { key: "persons", ownWeight: personDays(tenancy), totalWeight: totalPersonDays, days, periodDays };
      case "consumption": {
        const own = Number(cost.consumptionByUnit?.[unit.id] ?? 0n);
        const total = Object.values(cost.consumptionByUnit ?? {}).reduce((sum, v) => sum + Number(v), 0);
        return { key: "consumption", ownWeight: own, totalWeight: total, days, periodDays };
      }
      default:
        return { key: "direct", ownWeight: cost.directUnitId === unit.id ? 1 : 0, totalWeight: 1, days, periodDays };
    }
  };

  const result: SettlementResult = {
    ruleSetId: engine.ruleSetId,
    periodDays: engine.periodDays,
    deadline: engine.deadline,
    costs: costs.map((c) => ({
      category: c.category,
      key: c.key as SettlementResult["costs"][number]["key"],
      amountCents: Number(c.amountCents),
      directUnitId: c.directUnitId ?? null,
    })),
    statements: engine.statements.map((s) => {
      const tenancy = tenancies.find((t) => t.id === s.occupancyId)!;
      const s35 = section35aByTenancy.get(s.occupancyId);
      const s35Share = (category: OperatingCostCategoryKey, kind: "household" | "craftsman") =>
        Number(s35?.lines.find((l) => l.costId === `${category}::${kind}`)?.shareCents ?? 0n);
      let householdTotal = 0;
      let craftsmanTotal = 0;
      const lines = s.lines.map((l) => {
        const shareCents = Number(l.shareCents);
        let hh = s35Share(l.category, "household");
        let cr = s35Share(l.category, "craftsman");
        // Independent half-up rounding on household + craftsman cannot exceed the tenant's line share.
        if (shareCents >= 0 && hh + cr > shareCents) {
          let overflow = hh + cr - shareCents;
          const cutCr = Math.min(cr, overflow);
          cr -= cutCr;
          overflow -= cutCr;
          hh = Math.max(0, hh - overflow);
        }
        householdTotal += hh;
        craftsmanTotal += cr;
        return {
          category: l.category,
          shareCents,
          basis: basis(costs.find((c) => c.id === l.costId)!, tenancy),
          ...(hh > 0 ? { section35aHouseholdCents: hh } : {}),
          ...(cr > 0 ? { section35aCraftsmanCents: cr } : {}),
        };
      });
      return {
        tenancyId: s.occupancyId,
        unitId: s.unitId,
        days: s.days,
        lines,
        totalCents: Number(s.totalCents),
        advancesPaidCents: Number(s.advancesPaidCents),
        balanceCents: Number(s.balanceCents),
        ...(householdTotal > 0 || craftsmanTotal > 0 ? { section35a: { householdCents: householdTotal, craftsmanCents: craftsmanTotal } } : {}),
      };
    }),
    landlordCents: Number(engine.landlord.totalCents),
  };
  return { input, result };
}
