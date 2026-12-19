import { describe, expect, it } from "vitest";
import { configFromQuery, periodFromQuery } from "./settlement";

const propId = "11111111-1111-4111-8111-111111111111";
const unitId = "22222222-2222-4222-8222-222222222222";
const tenancyId = "33333333-3333-4333-8333-333333333333";

describe("periodFromQuery", () => {
  it("resolves month ranges including leap-year February", () => {
    expect(periodFromQuery({ propertyId: propId, from: "2024-02", to: "2024-02" })).toEqual({
      propertyId: propId,
      from: "2024-02-01",
      to: "2024-02-29",
      fromMonth: "2024-02",
      toMonth: "2024-02",
      costBasis: "payment_date",
    });
    expect(periodFromQuery({ propertyId: propId, from: "2025-02", to: "2025-02", costBasis: "service_period" })).toEqual({
      propertyId: propId,
      from: "2025-02-01",
      to: "2025-02-28",
      fromMonth: "2025-02",
      toMonth: "2025-02",
      costBasis: "service_period",
    });
  });

  it("rejects inverted, invalid, or incomplete periods and defaults unknown costBasis", () => {
    expect(periodFromQuery({ propertyId: propId, from: "2026-06", to: "2026-05" })).toBeNull();
    expect(periodFromQuery({ propertyId: propId, from: "2026-13", to: "2026-12" })).toBeNull();
    expect(periodFromQuery({ from: "2026-01", to: "2026-12" })).toBeNull();
    expect(periodFromQuery({ propertyId: propId, from: "2026-01", to: "2026-12", costBasis: "accrual" })?.costBasis).toBe("payment_date");
  });
});

describe("configFromQuery", () => {
  const basePeriod = { propertyId: propId, from: "2026-01-01", to: "2026-12-31" };

  it("parses allocation keys, persons, and omits heating when disabled", () => {
    const cfg = configFromQuery(
      {
        key_insurance: "area",
        key_water_supply: "consumption",
        meter_water_supply: "water_cold",
        key_garden: "direct",
        unit_garden: unitId,
        [`persons_${tenancyId}`]: "3",
        vacancyPersons: "1",
      },
      basePeriod,
    );
    expect(cfg.heating).toBeUndefined();
    expect(cfg.keys).toEqual({
      insurance: { key: "area", directUnitId: null },
      water_supply: { key: "consumption", directUnitId: null, meterKind: "water_cold" },
      garden: { key: "direct", directUnitId: unitId },
    });
    expect(cfg.personsByTenancy).toEqual({ [tenancyId]: 3 });
    expect(cfg.vacancyPersons).toBe(1);
  });

  it("parses heating, combined separation methods, and CO2 options", () => {
    const heatMeter = configFromQuery(
      {
        includeHeating: "1",
        heatingShare: "65",
        hotWaterShare: "55",
        pre1994: "1",
        heatingBaseProration: "degree_days",
        combinedMethod: "heat_meter",
        totalHeatKwh: "10000",
        hotWaterHeatKwh: "2500",
        co2Cost: "120,50",
        co2Kg: "250,5",
        co2BuildingType: "non_residential",
        co2Restriction: "half",
      },
      basePeriod,
    );
    expect(heatMeter.heating).toEqual({
      heatingConsumptionSharePercent: 65,
      hotWaterConsumptionSharePercent: 55,
      pre1994UninsulatedOilGas: true,
      heatingBaseProration: "degree_days",
      combinedSeparation: { method: "heat_meter", totalHeatKwh: 10000, hotWaterHeatKwh: 2500 },
      co2: { co2CostCents: 12050, totalCo2Grams: 250500, restriction: "half", buildingType: "non_residential" },
    });

    const volume = configFromQuery(
      {
        includeHeating: "1",
        heatingBaseProration: "invalid_mode",
        combinedMethod: "volume_formula",
        totalHeatKwh: "8000",
        hotWaterVolumeM3: "42,5",
        hotWaterTempC: "58",
      },
      basePeriod,
    );
    expect(volume.heating?.heatingBaseProration).toBe("calendar_days");
    expect(volume.heating?.combinedSeparation).toEqual({
      method: "volume_formula",
      totalHeatKwh: 8000,
      hotWaterVolumeM3Milli: 42500,
      hotWaterTempC: 58,
    });

    const area = configFromQuery(
      {
        includeHeating: "1",
        combinedMethod: "area_formula",
        totalHeatKwh: "6000",
      },
      basePeriod,
    );
    expect(area.heating?.combinedSeparation).toEqual({ method: "area_formula", totalHeatKwh: 6000 });
  });
});
