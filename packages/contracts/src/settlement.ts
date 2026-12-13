import { z } from "zod";
import { OPERATING_COST_CATEGORY_KEYS, type OperatingCostCategoryKey } from "./finance.js";
import { centsSchema, idSchema, isoDateSchema, METER_KINDS } from "./master-data.js";

/** Allocation keys supported by the settlement engine and application. */
export const SETTLEMENT_KEYS = ["area", "units", "persons", "consumption", "direct"] as const;
export type SettlementKey = (typeof SETTLEMENT_KEYS)[number];

/** Whether settlement costs are selected by payment date or expense service period. */
export const COST_BASES = ["payment_date", "service_period"] as const;
export type CostBasis = (typeof COST_BASES)[number];

/** Heating and hot water are settled under HeizkostenV (see heatingPreviewSchema). */
export const HEATING_CATEGORY_KEYS: readonly OperatingCostCategoryKey[] = ["heating", "hot_water", "combined_heating_hot_water"];

const firstOfMonth = isoDateSchema.refine((d) => d.endsWith("-01"));
const lastOfMonth = isoDateSchema.refine((d) => {
  const next = new Date(`${d}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.getUTCDate() === 1;
});

/** § 556 (3) BGB: a settlement period covers whole months and at most 12 months. */
function atMostTwelveMonths(from: string, to: string): boolean {
  const fromYear = Number(from.slice(0, 4));
  const fromMonth = Number(from.slice(5, 7));
  const toYear = Number(to.slice(0, 4));
  const toMonth = Number(to.slice(5, 7));
  const months = (toYear - fromYear) * 12 + (toMonth - fromMonth) + 1;
  return months >= 1 && months <= 12;
}

/** A settlement covers whole months of one property (at most 12 months). */
export const settlementPeriodSchema = z
  .object({ propertyId: idSchema, from: firstOfMonth, to: lastOfMonth, costBasis: z.enum(COST_BASES).default("payment_date") })
  .refine((p) => p.from <= p.to && atMostTwelveMonths(p.from, p.to), { path: ["to"] });

export const CO2_RESTRICTIONS = ["none", "half", "exempt"] as const;
export type Co2Restriction = (typeof CO2_RESTRICTIONS)[number];
export const CO2_BUILDING_TYPES = ["residential", "non_residential"] as const;
export type Co2BuildingType = (typeof CO2_BUILDING_TYPES)[number];
export const HEATING_BASE_PRORATIONS = ["calendar_days", "degree_days"] as const;
export type HeatingBaseProration = (typeof HEATING_BASE_PRORATIONS)[number];

const MAX_QUANTITY = 100_000_000_000;

/** HeizkostenV + CO2KostAufG configuration shared by standalone heating preview and combined settlements. */
export const heatingOptionsSchema = z
  .object({
    heatingConsumptionSharePercent: z.number().int().min(50).max(70).default(70),
    hotWaterConsumptionSharePercent: z.number().int().min(50).max(70).optional(),
    pre1994UninsulatedOilGas: z.boolean().default(false),
    heatingBaseProration: z.enum(HEATING_BASE_PRORATIONS).default("calendar_days"),
    combinedSeparation: z
      .discriminatedUnion("method", [
        z
          .object({
            method: z.literal("heat_meter"),
            totalHeatKwh: z.number().int().min(1).max(MAX_QUANTITY),
            hotWaterHeatKwh: z.number().int().min(0).max(MAX_QUANTITY),
          })
          .refine((v) => v.hotWaterHeatKwh <= v.totalHeatKwh, { path: ["hotWaterHeatKwh"] }),
        z.object({
          method: z.literal("volume_formula"),
          totalHeatKwh: z.number().int().min(1).max(MAX_QUANTITY),
          hotWaterVolumeM3Milli: z.number().int().min(0).max(MAX_QUANTITY),
          hotWaterTempC: z.number().min(11).max(100).default(60),
        }),
        z.object({ method: z.literal("area_formula"), totalHeatKwh: z.number().int().min(1).max(MAX_QUANTITY) }),
      ])
      .optional(),
    heatingConsumptionByUnit: z.record(idSchema, z.number().int().min(0).max(MAX_QUANTITY)).optional(),
    hotWaterConsumptionByUnit: z.record(idSchema, z.number().int().min(0).max(MAX_QUANTITY)).optional(),
    co2: z
      .object({
        co2CostCents: centsSchema,
        totalCo2Grams: z.number().int().min(0).max(MAX_QUANTITY),
        restriction: z.enum(CO2_RESTRICTIONS).default("none"),
        buildingType: z.enum(CO2_BUILDING_TYPES).default("residential"),
      })
      .optional(),
    reductionByTenancy: z.record(idSchema, z.union([z.literal(0), z.literal(3), z.literal(6), z.literal(15)])).optional(),
  })
  .refine((p) => !p.pre1994UninsulatedOilGas || p.heatingConsumptionSharePercent === 70, { path: ["heatingConsumptionSharePercent"] });

export type HeatingOptions = z.infer<typeof heatingOptionsSchema>;

export const settlementConfigSchema = z
  .object({
    propertyId: idSchema,
    from: firstOfMonth,
    to: lastOfMonth,
    costBasis: z.enum(COST_BASES).optional(),
    /** Key for every category that has costs in the period. */
    keys: z.partialRecord(
      z.enum(OPERATING_COST_CATEGORY_KEYS),
      z
        .object({
          key: z.enum(SETTLEMENT_KEYS),
          directUnitId: idSchema.nullish(),
          /** Optional meter kind to pull consumption readings from when key === "consumption". */
          meterKind: z.enum(METER_KINDS).nullish(),
        })
        .refine((v) => v.key !== "direct" || Boolean(v.directUnitId), { path: ["directUnitId"] }),
    ),
    /** Persons per tenancy, needed for the `persons` key. */
    personsByTenancy: z.record(idSchema, z.number().int().min(0).max(99)).default({}),
    /** Persons a vacant unit counts as under the `persons` key. No default: the user decides. */
    vacancyPersons: z.number().int().min(0).max(99).nullish(),
    /** Optional HeizkostenV + CO2KostAufG configuration to include heating and hot water in this settlement. */
    heating: heatingOptionsSchema.optional(),
  })
  .refine((p) => p.from <= p.to && atMostTwelveMonths(p.from, p.to), { path: ["to"] });

export const settlementFinalizeSchema = settlementConfigSchema.and(z.object({ dueDate: isoDateSchema }));

export type SettlementConfig = z.infer<typeof settlementConfigSchema>;

export const heatingPreviewSchema = heatingOptionsSchema
  .and(
    z.object({
      propertyId: idSchema,
      from: firstOfMonth,
      to: lastOfMonth,
      costBasis: z.enum(COST_BASES).default("payment_date"),
    }),
  )
  .refine((p) => p.from <= p.to && atMostTwelveMonths(p.from, p.to), { path: ["to"] });

export type HeatingPreviewInput = z.infer<typeof heatingPreviewSchema>;

export interface HeatingPreviewResult {
  readonly ruleSetId: string;
  readonly periodDays: number;
  readonly deadline: string;
  readonly heatingTotalCents: number;
  readonly hotWaterTotalCents: number;
  readonly co2: {
    readonly emissionTenthKgPerSqm: number;
    readonly tier: number;
    readonly landlordPercent: number;
    readonly tenantPercent: number;
    readonly landlordShareCents: number;
    readonly tenantShareCents: number;
  } | null;
  readonly statements: readonly {
    readonly tenancyId: string;
    readonly unitId: string;
    readonly days: number;
    readonly heatingBaseCents: number;
    readonly heatingConsumptionCents: number;
    readonly hotWaterBaseCents: number;
    readonly hotWaterConsumptionCents: number;
    readonly reductionCents: number;
    readonly totalCents: number;
    readonly advancesPaidCents: number;
    readonly balanceCents: number;
  }[];
  readonly landlord: {
    readonly co2ShareCents: number;
    readonly vacancyCents: number;
    readonly reductionCents: number;
    readonly totalCents: number;
  };
}

export interface SettlementDraft {
  readonly propertyId: string;
  readonly from: string;
  readonly to: string;
  readonly periodDays: number;
  readonly units: readonly {
    readonly id: string;
    readonly label: string;
    /** Area valid for the whole period (or time-weighted average when changing mid-period); null if uncovered days exist. */
    readonly areaCentiSqm: number | null;
  }[];
  readonly tenancies: readonly {
    readonly id: string;
    readonly unitId: string;
    readonly days: number;
    /** Starting value for the persons key: recorded occupants, else the number of named tenants. */
    readonly tenantCount: number;
    /** Covered operating cost advances charged for months of the period. */
    readonly advancesPaidCents: number;
    /** Covered heating advances charged for months of the period. */
    readonly heatingAdvancesPaidCents: number;
  }[];
  /** Allocable costs per category: expense lines of the property in the period. */
  readonly costs: readonly {
    readonly category: OperatingCostCategoryKey;
    readonly amountCents: number;
    readonly lineCount: number;
    readonly section35aHouseholdCents?: number;
    readonly section35aCraftsmanCents?: number;
  }[];
  /** Heating and hot water costs in the period, settled under HeizkostenV. */
  readonly excluded: readonly { readonly category: OperatingCostCategoryKey; readonly amountCents: number }[];
}

/** How a tenancy's share of one cost was derived, for the statement. */
export interface ShareBasis {
  readonly key: SettlementKey;
  /** The tenancy's or unit's weight and the total: area in centi-m², units, person-days, or metered consumption. */
  readonly ownWeight: number;
  readonly totalWeight: number;
  /** Days of the tenancy in the period and days of the period; not used by `persons`, which counts days itself. */
  readonly days: number;
  readonly periodDays: number;
}

export interface SettlementCorrectionSummary {
  readonly previousSettlementId: string;
  readonly lines: readonly {
    readonly tenancyId: string;
    readonly previousBalanceCents: number;
    readonly correctedBalanceCents: number;
    readonly deltaBalanceCents: number;
  }[];
  readonly landlordDeltaCents: number;
}

export interface SettlementHeatingSummary {
  readonly heatingTotalCents: number;
  readonly hotWaterTotalCents: number;
  readonly heatingConsumptionSharePercent: number;
  readonly hotWaterConsumptionSharePercent: number;
  readonly co2: HeatingPreviewResult["co2"];
  readonly landlord: HeatingPreviewResult["landlord"];
}

export interface SettlementHeatingStatement {
  readonly heatingBaseCents: number;
  readonly heatingConsumptionCents: number;
  readonly hotWaterBaseCents: number;
  readonly hotWaterConsumptionCents: number;
  readonly reductionCents: number;
  readonly totalCents: number;
  readonly advancesPaidCents: number;
  readonly balanceCents: number;
}

export interface SettlementResult {
  readonly ruleSetId: string;
  readonly periodDays: number;
  /** Last day the statement can reach the tenant in time. */
  readonly deadline: string;
  readonly costs: readonly { readonly category: OperatingCostCategoryKey; readonly key: SettlementKey; readonly amountCents: number; readonly directUnitId: string | null }[];
  readonly statements: readonly {
    readonly tenancyId: string;
    readonly unitId: string;
    readonly days: number;
    readonly lines: readonly {
      readonly category: OperatingCostCategoryKey;
      readonly shareCents: number;
      readonly basis: ShareBasis;
      readonly section35aHouseholdCents?: number;
      readonly section35aCraftsmanCents?: number;
    }[];
    readonly totalCents: number;
    readonly advancesPaidCents: number;
    /** Positive: the tenant owes it. Negative: the tenant gets it back. */
    readonly balanceCents: number;
    /** Tenant share of § 35a EStG labour costs split by the same keys as the underlying operating costs. */
    readonly section35a?: { readonly householdCents: number; readonly craftsmanCents: number };
    /** Present when heating & hot water costs (HeizkostenV / CO2KostAufG) were settled together. */
    readonly heating?: SettlementHeatingStatement;
  }[];
  /** Shares of vacant units and days, borne by the landlord (including landlord CO2 & heating shares when combined). */
  readonly landlordCents: number;
  /** Present when heating & hot water costs (HeizkostenV / CO2KostAufG) were settled together. */
  readonly heating?: SettlementHeatingSummary;
  /** Present on correction settlements: delta compared to the superseded settlement. */
  readonly correction?: SettlementCorrectionSummary;
}

export interface Settlement {
  readonly id: string;
  readonly propertyId: string;
  readonly from: string;
  readonly to: string;
  readonly dueDate: string;
  readonly createdAt: string;
  readonly result: SettlementResult;
  /** Charge created for each tenancy that owes a balance (or positive correction delta). */
  readonly chargeIds: Readonly<Record<string, string>>;
  /** Refund in force for each tenancy whose credit was paid out. */
  readonly refundIds: Readonly<Record<string, string>>;
  /** Cancelled settlements count for nothing; the period can be settled again. */
  readonly cancelled: boolean;
  /** Set when this settlement corrects an earlier finalized settlement. */
  readonly correctsSettlementId?: string;
  /** True when a later correction settlement superseded this one. */
  readonly superseded?: boolean;
}

export interface SettlementSummary {
  readonly id: string;
  readonly propertyId: string;
  readonly from: string;
  readonly to: string;
  readonly createdAt: string;
  readonly statementCount: number;
  readonly cancelled: boolean;
  readonly correctsSettlementId?: string;
  readonly superseded?: boolean;
}
