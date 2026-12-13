import {
  CO2_BUILDING_TYPES,
  CO2_RESTRICTIONS,
  COST_BASES,
  HEATING_BASE_PRORATIONS,
  METER_KINDS,
  OPERATING_COST_CATEGORY_KEYS,
  SETTLEMENT_KEYS,
  type Co2BuildingType,
  type Co2Restriction,
  type CostBasis,
  type HeatingBaseProration,
  type HeatingOptions,
  type Meter,
  type SettlementConfig,
  type SettlementKey,
} from "@hv/contracts";
import { parseMoney } from "./money";

export type SearchParams = Record<string, string | string[] | undefined>;

const one = (params: SearchParams, name: string) => {
  const value = params[name];
  return typeof value === "string" ? value : undefined;
};

const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Months YYYY-MM from the query, as the first and last day of the period. */
export function periodFromQuery(
  params: SearchParams,
): { propertyId: string; from: string; to: string; fromMonth: string; toMonth: string; costBasis: CostBasis } | null {
  const propertyId = one(params, "propertyId");
  const fromMonth = one(params, "from");
  const toMonth = one(params, "to");
  if (!propertyId || !fromMonth || !toMonth || !VALID_MONTH.test(fromMonth) || !VALID_MONTH.test(toMonth)) return null;
  if (fromMonth > toMonth) return null;
  const [y, m] = toMonth.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const rawBasis = one(params, "costBasis");
  const costBasis: CostBasis = rawBasis && (COST_BASES as readonly string[]).includes(rawBasis) ? (rawBasis as CostBasis) : "payment_date";
  return { propertyId, from: `${fromMonth}-01`, to: last, fromMonth, toMonth, costBasis };
}

function parseNonNegInt(raw: string | undefined): number | undefined {
  if (!raw || !/^\d+$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseHeatingFromQuery(params: SearchParams): HeatingOptions | undefined {
  if (one(params, "includeHeating") !== "1") return undefined;
  const heatingShare = parseNonNegInt(one(params, "heatingShare")) ?? 70;
  const hotWaterShare = parseNonNegInt(one(params, "hotWaterShare"));
  const pre1994UninsulatedOilGas = one(params, "pre1994") === "1";
  const rawProration = one(params, "heatingBaseProration");
  const heatingBaseProration: HeatingBaseProration =
    rawProration && (HEATING_BASE_PRORATIONS as readonly string[]).includes(rawProration) ? (rawProration as HeatingBaseProration) : "calendar_days";

  let combinedSeparation: HeatingOptions["combinedSeparation"];
  const method = one(params, "combinedMethod");
  const totalHeatKwh = parseNonNegInt(one(params, "totalHeatKwh"));
  if (method === "heat_meter" && totalHeatKwh !== undefined) {
    const hotWaterHeatKwh = parseNonNegInt(one(params, "hotWaterHeatKwh")) ?? 0;
    combinedSeparation = { method: "heat_meter", totalHeatKwh, hotWaterHeatKwh };
  } else if (method === "volume_formula" && totalHeatKwh !== undefined) {
    const volM3 = Number((one(params, "hotWaterVolumeM3") ?? "0").replace(",", "."));
    const tempC = Number((one(params, "hotWaterTempC") ?? "60").replace(",", "."));
    combinedSeparation = {
      method: "volume_formula",
      totalHeatKwh,
      hotWaterVolumeM3Milli: Number.isFinite(volM3) && volM3 >= 0 ? Math.round(volM3 * 1000) : 0,
      hotWaterTempC: Number.isFinite(tempC) && tempC >= 11 && tempC <= 100 ? tempC : 60,
    };
  } else if (method === "area_formula" && totalHeatKwh !== undefined) {
    combinedSeparation = { method: "area_formula", totalHeatKwh };
  }

  let co2: HeatingOptions["co2"];
  const co2CostRaw = one(params, "co2Cost")?.trim();
  const co2KgRaw = one(params, "co2Kg")?.trim();
  if (co2CostRaw && co2KgRaw) {
    const co2CostCents = parseMoney(co2CostRaw);
    const co2Kg = Number(co2KgRaw.replace(",", "."));
    const rawRestriction = one(params, "co2Restriction");
    const restriction: Co2Restriction =
      rawRestriction && (CO2_RESTRICTIONS as readonly string[]).includes(rawRestriction) ? (rawRestriction as Co2Restriction) : "none";
    const rawBuildingType = one(params, "co2BuildingType");
    const buildingType: Co2BuildingType =
      rawBuildingType && (CO2_BUILDING_TYPES as readonly string[]).includes(rawBuildingType) ? (rawBuildingType as Co2BuildingType) : "residential";
    if (co2CostCents !== null && co2CostCents >= 0 && Number.isFinite(co2Kg) && co2Kg >= 0) {
      co2 = { co2CostCents, totalCo2Grams: Math.round(co2Kg * 1000), restriction, buildingType };
    }
  }

  return {
    heatingConsumptionSharePercent: heatingShare,
    ...(hotWaterShare !== undefined ? { hotWaterConsumptionSharePercent: hotWaterShare } : {}),
    pre1994UninsulatedOilGas,
    heatingBaseProration,
    ...(combinedSeparation ? { combinedSeparation } : {}),
    ...(co2 ? { co2 } : {}),
  };
}

/**
 * The user's choices as query parameters: key_<category>, unit_<category>,
 * meter_<category>, persons_<tenancyId>, vacancyPersons, costBasis, and optional heating options.
 */
export function configFromQuery(
  params: SearchParams,
  period: { propertyId: string; from: string; to: string; costBasis?: CostBasis },
): SettlementConfig {
  const keys: SettlementConfig["keys"] = {};
  for (const category of OPERATING_COST_CATEGORY_KEYS) {
    const key = one(params, `key_${category}`);
    if (key && (SETTLEMENT_KEYS as readonly string[]).includes(key)) {
      const rawMeter = one(params, `meter_${category}`);
      const meterKind = rawMeter && (METER_KINDS as readonly string[]).includes(rawMeter) ? (rawMeter as Meter["kind"]) : null;
      keys[category] = { key: key as SettlementKey, directUnitId: one(params, `unit_${category}`) || null, ...(meterKind ? { meterKind } : {}) };
    }
  }
  const personsByTenancy: Record<string, number> = {};
  for (const [name, value] of Object.entries(params)) {
    if (name.startsWith("persons_") && typeof value === "string" && /^\d{1,2}$/.test(value)) personsByTenancy[name.slice("persons_".length)] = Number(value);
  }
  const vacancy = one(params, "vacancyPersons");
  const heating = parseHeatingFromQuery(params);
  return {
    propertyId: period.propertyId,
    from: period.from,
    to: period.to,
    ...(period.costBasis ? { costBasis: period.costBasis } : {}),
    keys,
    personsByTenancy,
    vacancyPersons: vacancy && /^\d{1,2}$/.test(vacancy) ? Number(vacancy) : null,
    ...(heating ? { heating } : {}),
  };
}
