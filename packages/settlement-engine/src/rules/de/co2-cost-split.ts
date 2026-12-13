/**
 * Residential CO2 cost split according to CO2KostAufG §§ 5, 6, 7, 9 and Annex
 * (Stufenmodell). See docs/domain-rules/heating-and-co2.md.
 *
 * Pure integer arithmetic: emissions are evaluated in tenths of kg CO2/m²/a
 * (rounded half-up per § 5 (2) CO2KostAufG) and shares in basis points (1/100%).
 */

export type Co2Restriction = "none" | "half" | "exempt";
export type Co2BuildingType = "residential" | "non_residential";

export interface Co2Tier {
  readonly tier: number;
  /** Exclusive upper bound in tenths of kg CO2/m²/a (null for tier 10: >= 52.0). */
  readonly maxExclusiveTenthKgPerSqm: number | null;
  readonly landlordPercent: number;
  readonly tenantPercent: number;
}

/** Annex (zu §§ 5, 6, 7) CO2KostAufG 10-step table for residential buildings. */
export const CO2_RESIDENTIAL_TIERS: readonly Co2Tier[] = [
  { tier: 1, maxExclusiveTenthKgPerSqm: 120, landlordPercent: 0, tenantPercent: 100 },
  { tier: 2, maxExclusiveTenthKgPerSqm: 170, landlordPercent: 10, tenantPercent: 90 },
  { tier: 3, maxExclusiveTenthKgPerSqm: 220, landlordPercent: 20, tenantPercent: 80 },
  { tier: 4, maxExclusiveTenthKgPerSqm: 270, landlordPercent: 30, tenantPercent: 70 },
  { tier: 5, maxExclusiveTenthKgPerSqm: 320, landlordPercent: 40, tenantPercent: 60 },
  { tier: 6, maxExclusiveTenthKgPerSqm: 370, landlordPercent: 50, tenantPercent: 50 },
  { tier: 7, maxExclusiveTenthKgPerSqm: 420, landlordPercent: 60, tenantPercent: 40 },
  { tier: 8, maxExclusiveTenthKgPerSqm: 470, landlordPercent: 70, tenantPercent: 30 },
  { tier: 9, maxExclusiveTenthKgPerSqm: 520, landlordPercent: 80, tenantPercent: 20 },
  { tier: 10, maxExclusiveTenthKgPerSqm: null, landlordPercent: 95, tenantPercent: 5 },
];

export interface Co2SplitInput {
  /** Total CO2 costs billed by the energy supplier in cents. */
  readonly co2CostCents: bigint;
  /** Total annual CO2 emissions of the building in grams (1 kg = 1000 g). */
  readonly totalCo2Grams: bigint;
  /** Total living area of the building in hundredths of a square metre (1 m² = 100). */
  readonly totalAreaCentiSqm: bigint;
  /** § 9 CO2KostAufG energetic renovation restrictions (monument/milieu protection). */
  readonly restriction?: Co2Restriction;
  /** Residential 10-step model (§§ 5–7) or non-residential flat 50/50 split (§ 8 CO2KostAufG). */
  readonly buildingType?: Co2BuildingType;
}

export interface Co2SplitResult {
  /** Specific emission rounded half-up to 0.1 kg CO2/m²/a, as integer tenths (e.g. 300 = 30.0). */
  readonly emissionTenthKgPerSqm: number;
  /** Tier 1–10 for residential buildings; 0 for flat 50/50 non-residential split (§ 8 CO2KostAufG). */
  readonly tier: number;
  readonly buildingType: Co2BuildingType;
  /** Effective landlord percentage (may be halved to e.g. 47.5% under § 9 CO2KostAufG). */
  readonly landlordPercent: number;
  readonly tenantPercent: number;
  readonly landlordShareCents: bigint;
  readonly tenantShareCents: bigint;
}

export function splitCo2Costs(input: Co2SplitInput): Co2SplitResult {
  if (input.co2CostCents < 0n) throw new RangeError("co2CostCents must not be negative");
  if (input.totalCo2Grams < 0n) throw new RangeError("totalCo2Grams must not be negative");
  if (input.totalAreaCentiSqm <= 0n) throw new RangeError("totalAreaCentiSqm must be positive");

  const buildingType = input.buildingType ?? "residential";
  if (buildingType !== "residential" && buildingType !== "non_residential") {
    throw new RangeError(`Invalid CO2 buildingType: ${String(buildingType)}`);
  }

  // (totalCo2Grams / 1000) / (totalAreaCentiSqm / 100) * 10 = totalCo2Grams / totalAreaCentiSqm.
  const emissionTenth = Number((input.totalCo2Grams * 2n + input.totalAreaCentiSqm) / (input.totalAreaCentiSqm * 2n));
  const tier =
    buildingType === "non_residential"
      ? { tier: 0, landlordPercent: 50, tenantPercent: 50 }
      : (CO2_RESIDENTIAL_TIERS.find((t) => t.maxExclusiveTenthKgPerSqm === null || emissionTenth < t.maxExclusiveTenthKgPerSqm) ??
          CO2_RESIDENTIAL_TIERS[CO2_RESIDENTIAL_TIERS.length - 1]!);

  const restriction = input.restriction ?? "none";
  if (restriction !== "none" && restriction !== "half" && restriction !== "exempt") {
    throw new RangeError(`Invalid CO2 restriction: ${String(restriction)}`);
  }
  // Basis points (10000 = 100%) allow exact halving of odd percentages (e.g. 95% -> 47.5% = 4750 bps).
  let landlordBps = tier.landlordPercent * 100;
  if (restriction === "half") landlordBps = Math.floor(landlordBps / 2);
  else if (restriction === "exempt") landlordBps = 0;

  const landlordShareCents = (input.co2CostCents * BigInt(landlordBps) * 2n + 10000n) / 20000n;
  const tenantShareCents = input.co2CostCents - landlordShareCents;

  return {
    emissionTenthKgPerSqm: emissionTenth,
    tier: tier.tier,
    buildingType,
    landlordPercent: landlordBps / 100,
    tenantPercent: (10000 - landlordBps) / 100,
    landlordShareCents,
    tenantShareCents,
  };
}
