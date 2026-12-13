import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { diffSettlements, separateCombinedHeat, settleHeatingCosts, splitCo2Costs, type Co2Restriction } from "./index.js";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const readFixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as T;

describe("CO2KostAufG 10-tier residential split", () => {
  interface Co2Fixture {
    reviewed: boolean;
    cases: {
      name: string;
      input: { co2CostCents: string; totalCo2Grams: string; totalAreaCentiSqm: string; restriction?: Co2Restriction };
      expected: {
        emissionTenthKgPerSqm: number;
        tier: number;
        landlordPercent: number;
        tenantPercent: number;
        landlordShareCents: string;
        tenantShareCents: string;
      };
    }[];
  }

  const fixture = readFixture<Co2Fixture>("co2-001-ten-tier-boundaries.json");

  for (const c of fixture.cases) {
    it(c.name, () => {
      const res = splitCo2Costs({
        co2CostCents: BigInt(c.input.co2CostCents),
        totalCo2Grams: BigInt(c.input.totalCo2Grams),
        totalAreaCentiSqm: BigInt(c.input.totalAreaCentiSqm),
        restriction: c.input.restriction,
      });
      expect({
        emissionTenthKgPerSqm: res.emissionTenthKgPerSqm,
        tier: res.tier,
        landlordPercent: res.landlordPercent,
        tenantPercent: res.tenantPercent,
        landlordShareCents: res.landlordShareCents.toString(),
        tenantShareCents: res.tenantShareCents.toString(),
      }).toEqual(c.expected);
      expect(res.landlordShareCents + res.tenantShareCents).toBe(BigInt(c.input.co2CostCents));
    });
  }
});

describe("HeizkostenV settlement and § 9 combined separation", () => {
  interface HeatingFixture {
    reviewed: boolean;
    input: {
      period: { from: string; to: string };
      units: { id: string; areaCentiSqm: string }[];
      occupancies: { id: string; unitId: string; from: string; to: string | null; advancesPaidCents: string }[];
      combinedCostCents: string;
      combinedSeparation: { method: "volume_formula"; totalHeatKwh: string; hotWaterVolumeM3Milli: string; hotWaterTempC: number };
      heatingConsumptionSharePercent: number;
      hotWaterConsumptionSharePercent: number;
      pre1994UninsulatedOilGas: boolean;
      heatingConsumptionByOccupancy: Record<string, string>;
      hotWaterConsumptionByOccupancy: Record<string, string>;
      co2: { co2CostCents: string; totalCo2Grams: string };
    };
    expected: {
      heatingTotalCents: string;
      hotWaterTotalCents: string;
      co2LandlordShareCents: string;
      co2TenantShareCents: string;
      statements: {
        occupancyId: string;
        heatingBaseCents: string;
        heatingConsumptionCents: string;
        hotWaterBaseCents: string;
        hotWaterConsumptionCents: string;
        reductionCents: string;
        totalCents: string;
        balanceCents: string;
      }[];
      landlordTotalCents: string;
    };
  }

  it("matches hand-calculated combined heating/hot-water/CO2 fixture to the cent", () => {
    const f = readFixture<HeatingFixture>("heating-001-heizkostenv-70-30-combined.json");
    const res = settleHeatingCosts({
      period: f.input.period,
      units: f.input.units.map((u) => ({ id: u.id, areaCentiSqm: BigInt(u.areaCentiSqm) })),
      occupancies: f.input.occupancies.map((o) => ({ ...o, advancesPaidCents: BigInt(o.advancesPaidCents) })),
      combinedCostCents: BigInt(f.input.combinedCostCents),
      combinedSeparation: {
        method: "volume_formula",
        totalHeatKwh: BigInt(f.input.combinedSeparation.totalHeatKwh),
        hotWaterVolumeM3Milli: BigInt(f.input.combinedSeparation.hotWaterVolumeM3Milli),
        hotWaterTempC: f.input.combinedSeparation.hotWaterTempC,
      },
      heatingConsumptionSharePercent: f.input.heatingConsumptionSharePercent,
      hotWaterConsumptionSharePercent: f.input.hotWaterConsumptionSharePercent,
      pre1994UninsulatedOilGas: f.input.pre1994UninsulatedOilGas,
      heatingConsumptionByOccupancy: Object.fromEntries(Object.entries(f.input.heatingConsumptionByOccupancy).map(([k, v]) => [k, BigInt(v)])),
      hotWaterConsumptionByOccupancy: Object.fromEntries(Object.entries(f.input.hotWaterConsumptionByOccupancy).map(([k, v]) => [k, BigInt(v)])),
      co2: { co2CostCents: BigInt(f.input.co2.co2CostCents), totalCo2Grams: BigInt(f.input.co2.totalCo2Grams) },
    });

    expect(res.heatingTotalCents.toString()).toBe(f.expected.heatingTotalCents);
    expect(res.hotWaterTotalCents.toString()).toBe(f.expected.hotWaterTotalCents);
    expect(res.co2?.landlordShareCents.toString()).toBe(f.expected.co2LandlordShareCents);
    expect(res.co2?.tenantShareCents.toString()).toBe(f.expected.co2TenantShareCents);
    expect(res.landlord.totalCents.toString()).toBe(f.expected.landlordTotalCents);
    expect(
      res.statements.map((s) => ({
        occupancyId: s.occupancyId,
        heatingBaseCents: s.heatingBaseCents.toString(),
        heatingConsumptionCents: s.heatingConsumptionCents.toString(),
        hotWaterBaseCents: s.hotWaterBaseCents.toString(),
        hotWaterConsumptionCents: s.hotWaterConsumptionCents.toString(),
        reductionCents: s.reductionCents.toString(),
        totalCents: s.totalCents.toString(),
        balanceCents: s.balanceCents.toString(),
      })),
    ).toEqual(f.expected.statements);

    // Every single cent of total combined cost is assigned either to tenancies or landlord.
    const tenantSum = res.statements.reduce((sum, s) => sum + s.totalCents, 0n);
    expect(tenantSum + res.landlord.totalCents).toBe(BigInt(f.input.combinedCostCents));
  });

  it("enforces § 7 (1) 50–70% bounds, mandatory 70/30 for pre-1994 oil/gas, and § 12 tenant reductions", () => {
    const base = {
      period: { from: "2026-01-01", to: "2026-12-31" },
      units: [{ id: "A", areaCentiSqm: 10000n }],
      occupancies: [{ id: "T1", unitId: "A", from: "2026-01-01", to: null, advancesPaidCents: 0n, reductionPercent: 15 as const }],
      heatingCostCents: 100000n,
      heatingConsumptionByUnit: { A: 500n },
    };
    expect(() => settleHeatingCosts({ ...base, heatingConsumptionSharePercent: 40 })).toThrow(/between 50 and 70/);
    expect(() => settleHeatingCosts({ ...base, heatingConsumptionSharePercent: 50, pre1994UninsulatedOilGas: true })).toThrow(/must be 70%/);

    const reduced = settleHeatingCosts({ ...base, heatingConsumptionSharePercent: 70 });
    expect(reduced.statements[0]!.reductionCents).toBe(15000n);
    expect(reduced.statements[0]!.totalCents).toBe(85000n);
    expect(reduced.landlord.reductionCents).toBe(15000n);
    expect(reduced.statements[0]!.totalCents + reduced.landlord.totalCents).toBe(100000n);
  });

  it("supports § 9 heat_meter and 32 kWh/m² area_formula separation", () => {
    const metered = separateCombinedHeat(100000n, { method: "heat_meter", totalHeatKwh: 20000n, hotWaterHeatKwh: 4000n });
    expect([metered.heatingCostCents, metered.hotWaterCostCents]).toEqual([80000n, 20000n]);

    // 100 m² -> 3200 kWh hot water out of 16000 kWh total = 20%.
    const areaBased = separateCombinedHeat(100000n, { method: "area_formula", totalHeatKwh: 16000n, totalAreaCentiSqm: 10000n });
    expect([areaBased.heatingCostCents, areaBased.hotWaterCostCents]).toEqual([80000n, 20000n]);

    // heat_meter rejects hotWaterHeatKwh > totalHeatKwh instead of silently clamping.
    expect(() => separateCombinedHeat(100000n, { method: "heat_meter", totalHeatKwh: 10000n, hotWaterHeatKwh: 20000n })).toThrow(/must not exceed/);
  });

  it("rejects duplicate ids, annualizes sub-year CO2 & area_formula, and adds separate costs alongside combined", () => {
    const subYear = settleHeatingCosts({
      period: { from: "2026-01-01", to: "2026-06-30" },
      units: [{ id: "A", areaCentiSqm: 10000n }],
      occupancies: [{ id: "T1", unitId: "A", from: "2026-01-01", to: null, advancesPaidCents: 0n }],
      combinedCostCents: 100000n,
      heatingCostCents: 10000n,
      combinedSeparation: { method: "area_formula", totalHeatKwh: 8000n, totalAreaCentiSqm: 10000n },
      heatingConsumptionSharePercent: 70,
      heatingConsumptionByUnit: { A: 100n },
      hotWaterConsumptionByUnit: { A: 100n },
      // 3000 kg over 181 days -> ~60.5 kg/m²/a -> Tier 10 (95% landlord), not Tier 5 (40%).
      co2: { co2CostCents: 10000n, totalCo2Grams: 3_000_000n },
    });
    expect(subYear.co2?.tier).toBe(10);
    expect(subYear.co2?.landlordShareCents).toBe(9500n);
    // All 1100.00 EUR (combined + separate heating) conserved across tenant + landlord.
    expect(subYear.statements[0]!.totalCents + subYear.landlord.totalCents).toBe(110000n);
    // Duplicate unit id rejected.
    expect(() =>
      settleHeatingCosts({
        period: { from: "2026-01-01", to: "2026-12-31" },
        units: [
          { id: "A", areaCentiSqm: 5000n },
          { id: "A", areaCentiSqm: 5000n },
        ],
        occupancies: [{ id: "T1", unitId: "A", from: "2026-01-01", to: null, advancesPaidCents: 0n }],
        heatingCostCents: 10000n,
        heatingConsumptionSharePercent: 70,
        heatingConsumptionByUnit: { A: 100n },
      }),
    ).toThrow(/Unit ids must be unique/);
  });
});

describe("correction statement diff", () => {
  it("computes exact balance deltas per occupancy and for the landlord", () => {
    const diff = diffSettlements(
      {
        statements: [
          { occupancyId: "T1", totalCents: 100000n, advancesPaidCents: 90000n, balanceCents: 10000n },
          { occupancyId: "T2", totalCents: 50000n, advancesPaidCents: 60000n, balanceCents: -10000n },
        ],
        landlordTotalCents: 20000n,
      },
      {
        statements: [
          { occupancyId: "T1", totalCents: 95000n, advancesPaidCents: 90000n, balanceCents: 5000n },
          { occupancyId: "T2", totalCents: 54000n, advancesPaidCents: 60000n, balanceCents: -6000n },
        ],
        landlordTotalCents: 21000n,
      },
    );
    expect(diff).toEqual({
      lines: [
        { occupancyId: "T1", previousTotalCents: 100000n, correctedTotalCents: 95000n, previousBalanceCents: 10000n, correctedBalanceCents: 5000n, deltaBalanceCents: -5000n },
        { occupancyId: "T2", previousTotalCents: 50000n, correctedTotalCents: 54000n, previousBalanceCents: -10000n, correctedBalanceCents: -6000n, deltaBalanceCents: 4000n },
      ],
      landlordDeltaCents: 1000n,
    });
  });

  it("rejects small negative CO2 grams even under sub-year annualization", () => {
    expect(() =>
      settleHeatingCosts({
        period: { from: "2026-01-01", to: "2026-11-30" },
        units: [{ id: "U1", areaCentiSqm: 5000n }],
        occupancies: [{ id: "T1", unitId: "U1", from: "2026-01-01", to: "2026-11-30", advancesPaidCents: 0n }],
        heatingCostCents: 100000n,
        heatingConsumptionSharePercent: 70,
        heatingConsumptionByUnit: { U1: 1000n },
        co2: { co2CostCents: 1000n, totalCo2Grams: -1n },
      }),
    ).toThrow(RangeError);
  });
});
