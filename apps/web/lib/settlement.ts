import { COST_BASES, METER_KINDS, OPERATING_COST_CATEGORY_KEYS, SETTLEMENT_KEYS, type CostBasis, type Meter, type SettlementConfig, type SettlementKey } from "@hv/contracts";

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

/**
 * The user's choices as query parameters: key_<category>, unit_<category>,
 * meter_<category>, persons_<tenancyId>, vacancyPersons, costBasis.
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
  return {
    propertyId: period.propertyId,
    from: period.from,
    to: period.to,
    ...(period.costBasis ? { costBasis: period.costBasis } : {}),
    keys,
    personsByTenancy,
    vacancyPersons: vacancy && /^\d{1,2}$/.test(vacancy) ? Number(vacancy) : null,
  };
}
