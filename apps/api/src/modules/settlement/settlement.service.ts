import { Injectable } from "@nestjs/common";
import {
  HEATING_CATEGORY_KEYS,
  OPERATING_COST_CATEGORY_KEYS,
  type CostBasis,
  type HeatingOptions,
  type HeatingPreviewInput,
  type HeatingPreviewResult,
  type OperatingCostCategoryKey,
  type Settlement,
  type SettlementConfig,
  type SettlementDraft,
  type SettlementResult,
  type SettlementSummary,
} from "@hv/contracts";
import {
  daysInclusive,
  diffSettlements,
  overlapDays,
  settleHeatingCosts,
  type AreaPeriod,
  type CombinedSeparationInput,
  type PersonPeriod,
} from "@hv/settlement-engine";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";
import { settle, type SettlementData } from "./assemble.js";
import { loadUnitConsumption } from "./meter-consumption.js";

interface Loaded extends SettlementData {
  readonly units: {
    id: string;
    label: string;
    areaCentiSqm: number | null;
    areaPeriods?: readonly AreaPeriod[];
  }[];
  readonly tenancies: (SettlementData["tenancies"][number] & {
    tenantCount: number;
    heatingAdvancesPaidCents: bigint;
  })[];
  readonly costs: {
    category: OperatingCostCategoryKey;
    amountCents: bigint;
    lineCount: number;
    section35aHouseholdCents: bigint;
    section35aCraftsmanCents: bigint;
  }[];
  readonly excluded: { category: OperatingCostCategoryKey; amountCents: bigint }[];
}

type SettlementRow = Omit<Settlement, "correctsSettlementId" | "superseded"> & {
  correctsSettlementId: string | null;
  superseded: boolean;
};

type SettlementSummaryRow = Omit<SettlementSummary, "correctsSettlementId" | "superseded"> & {
  correctsSettlementId: string | null;
  superseded: boolean;
};

function formatSettlement(row: SettlementRow): Settlement {
  return {
    id: row.id,
    propertyId: row.propertyId,
    from: row.from,
    to: row.to,
    dueDate: row.dueDate,
    createdAt: row.createdAt,
    result: row.result,
    chargeIds: row.chargeIds,
    refundIds: row.refundIds,
    cancelled: row.cancelled,
    ...(row.correctsSettlementId ? { correctsSettlementId: row.correctsSettlementId } : {}),
    ...(row.superseded ? { superseded: true } : {}),
  };
}

function formatSummary(row: SettlementSummaryRow): SettlementSummary {
  return {
    id: row.id,
    propertyId: row.propertyId,
    from: row.from,
    to: row.to,
    createdAt: row.createdAt,
    statementCount: row.statementCount,
    cancelled: row.cancelled,
    ...(row.correctsSettlementId ? { correctsSettlementId: row.correctsSettlementId } : {}),
    ...(row.superseded ? { superseded: true } : {}),
  };
}

/** JSON with bigint amounts written as strings. */
const toJson = (value: unknown) => JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

@Injectable()
export class SettlementService {
  constructor(private readonly db: TenantDb) {}

  /** Everything the settlement of a property for a period would be built from. */
  draft(tenantId: string, propertyId: string, from: string, to: string, costBasis: CostBasis = "payment_date"): Promise<SettlementDraft> {
    return this.db.run(tenantId, async (c) => {
      const data = await this.load(c, propertyId, from, to, costBasis);
      const period = { from, to };
      return {
        propertyId,
        from,
        to,
        periodDays: overlapDays(period, period),
        units: data.units.map((u) => ({ id: u.id, label: u.label, areaCentiSqm: u.areaCentiSqm })),
        tenancies: data.tenancies
          .filter((t) => overlapDays(period, t) > 0)
          .map((t) => ({
            id: t.id,
            unitId: t.unitId,
            days: overlapDays(period, t),
            tenantCount: t.tenantCount,
            advancesPaidCents: Number(t.advancesPaidCents),
            heatingAdvancesPaidCents: Number(t.heatingAdvancesPaidCents),
          })),
        costs: data.costs.map((cost) => ({
          category: cost.category,
          amountCents: Number(cost.amountCents),
          lineCount: cost.lineCount,
          ...(cost.section35aHouseholdCents > 0n ? { section35aHouseholdCents: Number(cost.section35aHouseholdCents) } : {}),
          ...(cost.section35aCraftsmanCents > 0n ? { section35aCraftsmanCents: Number(cost.section35aCraftsmanCents) } : {}),
        })),
        excluded: data.excluded.map((cost) => ({ category: cost.category, amountCents: Number(cost.amountCents) })),
      };
    });
  }

  /** Calculates without storing anything. */
  preview(tenantId: string, config: SettlementConfig): Promise<SettlementResult> {
    return this.db.run(tenantId, async (c) => {
      const data = await this.load(c, config.propertyId, config.from, config.to, config.costBasis);
      return this.computeCombined(data, config).result;
    });
  }

  /**
   * Previews a HeizkostenV + CO2KostAufG heating and hot water settlement using
   * the property's units, tenancies, paid heating advances, heating expenses and
   * metered consumption (or explicit per-unit consumption readings).
   */
  previewHeating(tenantId: string, input: HeatingPreviewInput): Promise<HeatingPreviewResult> {
    return this.db.run(tenantId, async (c) => {
      const data = await this.load(c, input.propertyId, input.from, input.to, input.costBasis);
      return this.computeHeating(data, { from: input.from, to: input.to }, input);
    });
  }

  private computeHeating(data: Loaded, period: { from: string; to: string }, input: HeatingOptions): HeatingPreviewResult {
    const tenancies = data.tenancies.filter((t) => overlapDays(period, t) > 0);
    if (data.excluded.length === 0 || tenancies.length === 0) throw new ApiError("settlement_nothing_to_settle");
    const missingArea = data.units.filter((u) => u.areaCentiSqm === null).map((u) => `units.${u.id}`);
    if (missingArea.length > 0) throw new ApiError("settlement_unit_area", missingArea);

    const totalAreaCentiSqm = data.units.reduce((sum, u) => sum + BigInt(u.areaCentiSqm!), 0n);
    const heatingCost = data.excluded.find((e) => e.category === "heating")?.amountCents ?? 0n;
    const hotWaterCost = data.excluded.find((e) => e.category === "hot_water")?.amountCents ?? 0n;
    const combinedCost = data.excluded.find((e) => e.category === "combined_heating_hot_water")?.amountCents;

    let combinedSeparation: CombinedSeparationInput | undefined;
    if (combinedCost !== undefined) {
      if (!input.combinedSeparation) throw new ApiError("validation_failed", ["combinedSeparation"]);
      if (input.combinedSeparation.method === "heat_meter") {
        combinedSeparation = {
          method: "heat_meter",
          totalHeatKwh: BigInt(input.combinedSeparation.totalHeatKwh),
          hotWaterHeatKwh: BigInt(input.combinedSeparation.hotWaterHeatKwh),
        };
      } else if (input.combinedSeparation.method === "volume_formula") {
        combinedSeparation = {
          method: "volume_formula",
          totalHeatKwh: BigInt(input.combinedSeparation.totalHeatKwh),
          hotWaterVolumeM3Milli: BigInt(input.combinedSeparation.hotWaterVolumeM3Milli),
          hotWaterTempC: input.combinedSeparation.hotWaterTempC,
        };
      } else {
        combinedSeparation = {
          method: "area_formula",
          totalHeatKwh: BigInt(input.combinedSeparation.totalHeatKwh),
          totalAreaCentiSqm,
        };
      }
    }

    const toBigMap = (rec: Record<string, number> | undefined) =>
      rec ? Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, BigInt(v)])) : undefined;

    const heatFromMeters = data.consumptionByMeterKind?.get("heat");
    const hwFromMeters = data.consumptionByMeterKind?.get("water_hot");

    try {
      const res = settleHeatingCosts({
        period,
        units: data.units.map((u) => ({ id: u.id, areaCentiSqm: BigInt(u.areaCentiSqm!) })),
        occupancies: tenancies.map((t) => ({
          id: t.id,
          unitId: t.unitId,
          from: t.from,
          to: t.to,
          advancesPaidCents: t.heatingAdvancesPaidCents,
          reductionPercent: input.reductionByTenancy?.[t.id],
        })),
        heatingCostCents: heatingCost,
        hotWaterCostCents: hotWaterCost,
        ...(combinedCost !== undefined ? { combinedCostCents: combinedCost, combinedSeparation } : {}),
        heatingConsumptionSharePercent: input.heatingConsumptionSharePercent,
        hotWaterConsumptionSharePercent: input.hotWaterConsumptionSharePercent,
        pre1994UninsulatedOilGas: input.pre1994UninsulatedOilGas,
        heatingBaseProration: input.heatingBaseProration,
        heatingConsumptionByUnit: toBigMap(input.heatingConsumptionByUnit) ?? heatFromMeters,
        hotWaterConsumptionByUnit: toBigMap(input.hotWaterConsumptionByUnit) ?? hwFromMeters,
        ...(input.co2
          ? {
              co2: {
                co2CostCents: BigInt(input.co2.co2CostCents),
                totalCo2Grams: BigInt(input.co2.totalCo2Grams),
                restriction: input.co2.restriction,
                buildingType: input.co2.buildingType,
              },
            }
          : {}),
      });

      return {
        ruleSetId: res.ruleSetId,
        periodDays: res.periodDays,
        deadline: res.deadline,
        heatingTotalCents: Number(res.heatingTotalCents),
        hotWaterTotalCents: Number(res.hotWaterTotalCents),
        co2: res.co2
          ? {
              emissionTenthKgPerSqm: res.co2.emissionTenthKgPerSqm,
              tier: res.co2.tier,
              landlordPercent: res.co2.landlordPercent,
              tenantPercent: res.co2.tenantPercent,
              landlordShareCents: Number(res.co2.landlordShareCents),
              tenantShareCents: Number(res.co2.tenantShareCents),
            }
          : null,
        statements: res.statements.map((s) => ({
          tenancyId: s.occupancyId,
          unitId: s.unitId,
          days: s.days,
          heatingBaseCents: Number(s.heatingBaseCents),
          heatingConsumptionCents: Number(s.heatingConsumptionCents),
          hotWaterBaseCents: Number(s.hotWaterBaseCents),
          hotWaterConsumptionCents: Number(s.hotWaterConsumptionCents),
          reductionCents: Number(s.reductionCents),
          totalCents: Number(s.totalCents),
          advancesPaidCents: Number(s.advancesPaidCents),
          balanceCents: Number(s.balanceCents),
        })),
        landlord: {
          co2ShareCents: Number(res.landlord.co2ShareCents),
          vacancyCents: Number(res.landlord.vacancyCents),
          reductionCents: Number(res.landlord.reductionCents),
          totalCents: Number(res.landlord.totalCents),
        },
      };
    } catch (err) {
      if (err instanceof RangeError) throw new ApiError("validation_failed", ["heating"]);
      throw err;
    }
  }

  /** Computes operating costs and, when `config.heating` is set, merges HeizkostenV + CO2KostAufG into one settlement. */
  private computeCombined(data: Loaded, config: SettlementConfig): { input: unknown; result: SettlementResult } {
    if (!config.heating) {
      try {
        return settle(data, config);
      } catch (err) {
        if (err instanceof RangeError) throw new ApiError("validation_failed", ["to"]);
        throw err;
      }
    }

    const heating = this.computeHeating(data, { from: config.from, to: config.to }, config.heating);
    const heatingSummary: NonNullable<SettlementResult["heating"]> = {
      heatingTotalCents: heating.heatingTotalCents,
      hotWaterTotalCents: heating.hotWaterTotalCents,
      heatingConsumptionSharePercent: config.heating.heatingConsumptionSharePercent,
      hotWaterConsumptionSharePercent: config.heating.hotWaterConsumptionSharePercent ?? config.heating.heatingConsumptionSharePercent,
      co2: heating.co2,
      landlord: heating.landlord,
    };

    if (data.costs.length === 0) {
      return {
        input: { heating: config.heating },
        result: {
          ruleSetId: heating.ruleSetId,
          periodDays: heating.periodDays,
          deadline: heating.deadline,
          costs: [],
          statements: heating.statements.map((h) => ({
            tenancyId: h.tenancyId,
            unitId: h.unitId,
            days: h.days,
            lines: [],
            totalCents: h.totalCents,
            advancesPaidCents: h.advancesPaidCents,
            balanceCents: h.balanceCents,
            heating: {
              heatingBaseCents: h.heatingBaseCents,
              heatingConsumptionCents: h.heatingConsumptionCents,
              hotWaterBaseCents: h.hotWaterBaseCents,
              hotWaterConsumptionCents: h.hotWaterConsumptionCents,
              reductionCents: h.reductionCents,
              totalCents: h.totalCents,
              advancesPaidCents: h.advancesPaidCents,
              balanceCents: h.balanceCents,
            },
          })),
          landlordCents: heating.landlord.totalCents,
          heating: heatingSummary,
        },
      };
    }

    let operating: ReturnType<typeof settle>;
    try {
      operating = settle(data, config);
    } catch (err) {
      if (err instanceof RangeError) throw new ApiError("validation_failed", ["to"]);
      throw err;
    }
    const heatingByTenancy = new Map(heating.statements.map((s) => [s.tenancyId, s]));
    const statements = operating.result.statements.map((s) => {
      const h = heatingByTenancy.get(s.tenancyId);
      if (!h) return s;
      const totalCents = s.totalCents + h.totalCents;
      const advancesPaidCents = s.advancesPaidCents + h.advancesPaidCents;
      return {
        ...s,
        totalCents,
        advancesPaidCents,
        balanceCents: totalCents - advancesPaidCents,
        heating: {
          heatingBaseCents: h.heatingBaseCents,
          heatingConsumptionCents: h.heatingConsumptionCents,
          hotWaterBaseCents: h.hotWaterBaseCents,
          hotWaterConsumptionCents: h.hotWaterConsumptionCents,
          reductionCents: h.reductionCents,
          totalCents: h.totalCents,
          advancesPaidCents: h.advancesPaidCents,
          balanceCents: h.balanceCents,
        },
      };
    });

    return {
      input: { operating: operating.input, heating: config.heating },
      result: {
        ...operating.result,
        statements,
        landlordCents: operating.result.landlordCents + heating.landlord.totalCents,
        heating: heatingSummary,
      },
    };
  }

  /**
   * Calculates and stores the settlement for good. Every tenancy that owes a
   * balance gets a charge due on `dueDate`.
   */
  finalize(tenantId: string, config: SettlementConfig & { dueDate: string }): Promise<Settlement> {
    return this.db.run(tenantId, async (c) => {
      // One settlement per property at a time, so two runs cannot both pass the overlap check.
      await c.query("SELECT 1 FROM property WHERE id = $1 FOR UPDATE", [config.propertyId]);
      const data = await this.load(c, config.propertyId, config.from, config.to, config.costBasis);
      const { input, result } = this.computeCombined(data, config);
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO settlement (tenant_id, property_id, period, rule_set_id, due_date, input, result)
           VALUES ($1, $2, daterange($3::date, $4::date, '[]'), $5, $6, $7, $8) RETURNING id`,
          [tenantId, config.propertyId, config.from, config.to, result.ruleSetId, config.dueDate, toJson({ config, engine: input }), toJson(result)],
        )
      ).rows[0]!.id;
      for (const s of result.statements) {
        let chargeId: string | null = null;
        if (s.balanceCents > 0) {
          chargeId = (
            await c.query<{ id: string }>(
              `INSERT INTO rent_charge (tenant_id, tenancy_id, period_month, kind, amount_cents, due_date)
               VALUES ($1, $2, date_trunc('month', $3::date)::date, 'settlement_balance', $4, $3) RETURNING id`,
              [tenantId, s.tenancyId, config.dueDate, s.balanceCents],
            )
          ).rows[0]!.id;
        }
        await c.query(
          `INSERT INTO settlement_statement (tenant_id, settlement_id, tenancy_id, total_cents, advances_paid_cents, balance_cents, charge_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [tenantId, id, s.tenancyId, s.totalCents, s.advancesPaidCents, s.balanceCents, chargeId],
        );
      }
      return found(await this.read(c, id));
    });
  }

  /**
   * Creates a correction settlement superseding an earlier finalized settlement
   * for the same property and period. Computes the exact balance delta per
   * tenancy and creates a new settlement_balance charge only for positive deltas.
   */
  correct(tenantId: string, previousId: string, config: SettlementConfig & { dueDate: string }): Promise<Settlement> {
    return this.db.run(tenantId, async (c) => {
      const prev = found(
        (
          await c.query<{ propertyId: string; from: string; to: string; result: SettlementResult }>(
            `SELECT property_id AS "propertyId", lower(period)::text AS from, (upper(period) - 1)::text AS to, result
             FROM settlement WHERE id = $1 FOR UPDATE`,
            [previousId],
          )
        ).rows[0],
      );
      if (prev.propertyId !== config.propertyId || prev.from !== config.from || prev.to !== config.to) {
        throw new ApiError("validation_failed", ["propertyId"]);
      }

      // Marks the earlier settlement superseded (DB trigger refuses cancelled or already-superseded).
      await c.query("UPDATE settlement SET superseded_at = now() WHERE id = $1", [previousId]);

      // Walk the full correction chain up to previousId, close any stale unpaid receivable portions
      // on superseded settlements, and compute exact net cash already settled per tenancy.
      const chainRows = (
        await c.query<{ id: string }>(
          `WITH RECURSIVE chain AS (
             SELECT id, corrects_settlement_id FROM settlement WHERE id = $1
             UNION ALL
             SELECT s.id, s.corrects_settlement_id FROM settlement s JOIN chain ch ON s.id = ch.corrects_settlement_id
           )
           SELECT id FROM chain`,
          [previousId],
        )
      ).rows;
      const chainIds = chainRows.map((r) => r.id);

      const priorCharges = (
        await c.query<{ tenancyId: string; chargeId: string; amount: string; covered: string; cancelled: boolean }>(
          `SELECT st.tenancy_id AS "tenancyId", rc.id AS "chargeId", rc.amount_cents::text AS amount,
                  rc.cancelled_at IS NOT NULL AS cancelled,
                  coalesce((SELECT sum(a.amount_cents) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id
                            WHERE a.charge_id = rc.id AND p.reversal_entry_id IS NULL), 0)::text AS covered
           FROM settlement_statement st
           JOIN rent_charge rc ON rc.id = st.charge_id
           WHERE st.settlement_id = ANY($1::uuid[]) FOR UPDATE OF rc`,
          [chainIds],
        )
      ).rows;

      const paidByTenancy = new Map<string, number>();
      for (const ch of priorCharges) {
        const covered = Number(ch.covered);
        const amount = Number(ch.amount);
        paidByTenancy.set(ch.tenancyId, (paidByTenancy.get(ch.tenancyId) ?? 0) + covered);
        if (!ch.cancelled) {
          if (covered === 0) {
            await c.query("UPDATE rent_charge SET cancelled_at = now(), cancelled_by_correction = true WHERE id = $1", [ch.chargeId]);
          } else if (covered < amount) {
            await c.query("UPDATE rent_charge SET amount_cents = $2 WHERE id = $1", [ch.chargeId, covered]);
          }
        }
      }

      const priorRefunds = (
        await c.query<{ tenancyId: string; refunded: string }>(
          `SELECT tenancy_id AS "tenancyId", coalesce(sum(amount_cents), 0)::text AS refunded
           FROM credit_refund
           WHERE settlement_id = ANY($1::uuid[]) AND reversal_entry_id IS NULL
           GROUP BY tenancy_id`,
          [chainIds],
        )
      ).rows;
      const refundedByTenancy = new Map(priorRefunds.map((r) => [r.tenancyId, Number(r.refunded)]));

      const data = await this.load(c, config.propertyId, config.from, config.to, config.costBasis);
      const { input, result: rawResult } = this.computeCombined(data, config);
      const diff = diffSettlements(
        {
          statements: prev.result.statements.map((s) => ({
            occupancyId: s.tenancyId,
            totalCents: BigInt(s.totalCents),
            advancesPaidCents: BigInt(s.advancesPaidCents),
            balanceCents: BigInt(s.balanceCents),
          })),
          landlordTotalCents: BigInt(prev.result.landlordCents),
        },
        {
          statements: rawResult.statements.map((s) => ({
            occupancyId: s.tenancyId,
            totalCents: BigInt(s.totalCents),
            advancesPaidCents: BigInt(s.advancesPaidCents),
            balanceCents: BigInt(s.balanceCents),
          })),
          landlordTotalCents: BigInt(rawResult.landlordCents),
        },
      );

      // Effective net cash delta per tenancy: correctedBalance - (paidOnChain - refundedOnChain).
      const effectiveDeltaByTenancy = new Map<string, number>();
      const correctionLines = diff.lines.map((l) => {
        const netCashSettled = (paidByTenancy.get(l.occupancyId) ?? 0) - (refundedByTenancy.get(l.occupancyId) ?? 0);
        const correctedBalance = Number(l.correctedBalanceCents);
        const effectiveDelta = correctedBalance - netCashSettled;
        effectiveDeltaByTenancy.set(l.occupancyId, effectiveDelta);
        return {
          tenancyId: l.occupancyId,
          previousBalanceCents: Number(l.previousBalanceCents),
          correctedBalanceCents: correctedBalance,
          deltaBalanceCents: effectiveDelta,
        };
      });
      // Carry forward removed chain tenancies with unsettled net cash (e.g. s1 -> s2 -> s3).
      for (const tenancyId of new Set([...paidByTenancy.keys(), ...refundedByTenancy.keys()])) {
        if (effectiveDeltaByTenancy.has(tenancyId)) continue;
        const netCashSettled = (paidByTenancy.get(tenancyId) ?? 0) - (refundedByTenancy.get(tenancyId) ?? 0);
        if (netCashSettled === 0) continue;
        const effectiveDelta = -netCashSettled;
        effectiveDeltaByTenancy.set(tenancyId, effectiveDelta);
        correctionLines.push({
          tenancyId,
          previousBalanceCents: 0,
          correctedBalanceCents: 0,
          deltaBalanceCents: effectiveDelta,
        });
      }

      const result: SettlementResult = {
        ...rawResult,
        correction: {
          previousSettlementId: previousId,
          lines: correctionLines,
          landlordDeltaCents: Number(diff.landlordDeltaCents),
        },
      };

      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO settlement (tenant_id, property_id, period, rule_set_id, due_date, input, result, corrects_settlement_id)
           VALUES ($1, $2, daterange($3::date, $4::date, '[]'), $5, $6, $7, $8, $9) RETURNING id`,
          [tenantId, config.propertyId, config.from, config.to, result.ruleSetId, config.dueDate, toJson({ config, engine: input }), toJson(result), previousId],
        )
      ).rows[0]!.id;

      const statementByTenancy = new Map(result.statements.map((s) => [s.tenancyId, s]));
      const allTenancyIds = [...new Set([...result.statements.map((s) => s.tenancyId), ...correctionLines.map((l) => l.tenancyId)])];
      for (const tenancyId of allTenancyIds) {
        const s = statementByTenancy.get(tenancyId);
        const totalCents = s?.totalCents ?? 0;
        const advancesPaidCents = s?.advancesPaidCents ?? 0;
        const balanceCents = s?.balanceCents ?? 0;
        const delta = effectiveDeltaByTenancy.get(tenancyId) ?? balanceCents;
        let chargeId: string | null = null;
        if (delta > 0) {
          chargeId = (
            await c.query<{ id: string }>(
              `INSERT INTO rent_charge (tenant_id, tenancy_id, period_month, kind, amount_cents, due_date)
               VALUES ($1, $2, date_trunc('month', $3::date)::date, 'settlement_balance', $4, $3) RETURNING id`,
              [tenantId, tenancyId, config.dueDate, delta],
            )
          ).rows[0]!.id;
        }
        await c.query(
          `INSERT INTO settlement_statement (tenant_id, settlement_id, tenancy_id, total_cents, advances_paid_cents, balance_cents, delta_balance_cents, charge_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [tenantId, id, tenancyId, totalCents, advancesPaidCents, balanceCents, delta, chargeId],
        );
      }

      return found(await this.read(c, id));
    });
  }

  /**
   * Cancels a final settlement while nothing was paid on it: its balance
   * charges are cancelled, and the period can be settled again.
   */
  cancel(tenantId: string, id: string): Promise<Settlement> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM settlement WHERE id = $1 FOR UPDATE", [id])).rows[0]);
      // The database refuses a charge with money on it and a settlement with a credit paid out.
      await c.query(
        `UPDATE rent_charge SET cancelled_at = now()
         WHERE id IN (SELECT charge_id FROM settlement_statement WHERE settlement_id = $1 AND charge_id IS NOT NULL) AND cancelled_at IS NULL`,
        [id],
      );
      await c.query("UPDATE settlement SET cancelled_at = now() WHERE id = $1", [id]);
      return found(await this.read(c, id));
    });
  }

  list(tenantId: string, propertyId?: string): Promise<SettlementSummary[]> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<SettlementSummaryRow>(
          `SELECT s.id, s.property_id AS "propertyId", lower(s.period)::text AS from, (upper(s.period) - 1)::text AS to,
                  s.created_at::text AS "createdAt",
                  (SELECT count(*)::int FROM settlement_statement st WHERE st.settlement_id = s.id) AS "statementCount",
                  s.cancelled_at IS NOT NULL AS cancelled,
                  s.corrects_settlement_id AS "correctsSettlementId",
                  s.superseded_at IS NOT NULL AS superseded
           FROM settlement s WHERE ($1::uuid IS NULL OR s.property_id = $1)
           ORDER BY lower(s.period) DESC, s.created_at DESC`,
          [propertyId ?? null],
        )
      ).rows.map(formatSummary),
    );
  }

  get(tenantId: string, id: string): Promise<Settlement> {
    return this.db.run(tenantId, async (c) => found(await this.read(c, id)));
  }

  private async read(c: pg.PoolClient, id: string): Promise<Settlement | undefined> {
    const row = (
      await c.query<SettlementRow>(
        `SELECT s.id, s.property_id AS "propertyId", lower(s.period)::text AS from, (upper(s.period) - 1)::text AS to,
                s.due_date::text AS "dueDate", s.created_at::text AS "createdAt", s.result,
                coalesce((SELECT jsonb_object_agg(st.tenancy_id, st.charge_id) FROM settlement_statement st
                          WHERE st.settlement_id = s.id AND st.charge_id IS NOT NULL), '{}') AS "chargeIds",
                coalesce((SELECT jsonb_object_agg(r.tenancy_id, r.id) FROM credit_refund r
                          WHERE r.settlement_id = s.id AND r.reversal_entry_id IS NULL), '{}') AS "refundIds",
                s.cancelled_at IS NOT NULL AS cancelled,
                s.corrects_settlement_id AS "correctsSettlementId",
                s.superseded_at IS NOT NULL AS superseded
         FROM settlement s WHERE s.id = $1`,
        [id],
      )
    ).rows[0];
    return row ? formatSettlement(row) : undefined;
  }

  private async load(c: pg.PoolClient, propertyId: string, from: string, to: string, costBasis: CostBasis = "payment_date"): Promise<Loaded> {
    found((await c.query("SELECT 1 FROM property WHERE id = $1", [propertyId])).rows[0]);
    const period = { from, to };
    const periodDays = overlapDays(period, period);

    const rawUnits = (
      await c.query<{ id: string; label: string }>(
        `SELECT u.id, u.label
         FROM unit u JOIN building b ON b.id = u.building_id
         WHERE b.property_id = $1 ORDER BY b.street, u.label, u.id`,
        [propertyId],
      )
    ).rows;
    const unitIds = rawUnits.map((u) => u.id);

    const areaRows =
      unitIds.length === 0
        ? []
        : (
            await c.query<{ unitId: string; areaCentiSqm: number; from: string; to: string | null }>(
              `SELECT unit_id AS "unitId", area_centi_sqm AS "areaCentiSqm", lower(valid)::text AS from, (upper(valid) - 1)::text AS to
               FROM unit_area
               WHERE unit_id = ANY($1::uuid[]) AND valid && daterange($2::date, $3::date, '[]')
               ORDER BY unit_id, lower(valid)`,
              [unitIds, from, to],
            )
          ).rows;
    const areasByUnit = new Map<string, AreaPeriod[]>();
    for (const r of areaRows) {
      const list = areasByUnit.get(r.unitId) ?? [];
      list.push({ from: r.from, to: r.to, areaCentiSqm: BigInt(r.areaCentiSqm) });
      areasByUnit.set(r.unitId, list);
    }

    const units = rawUnits.map((u) => {
      const segs = areasByUnit.get(u.id) ?? [];
      let covered = 0;
      let weightedSum = 0n;
      for (const s of segs) {
        const d = overlapDays(period, s);
        covered += d;
        weightedSum += s.areaCentiSqm * BigInt(d);
      }
      if (covered !== periodDays || segs.length === 0) {
        return { id: u.id, label: u.label, areaCentiSqm: null };
      }
      if (segs.length === 1) {
        return { id: u.id, label: u.label, areaCentiSqm: Number(segs[0]!.areaCentiSqm) };
      }
      const avg = Number((weightedSum * 2n + BigInt(periodDays)) / (BigInt(periodDays) * 2n));
      return { id: u.id, label: u.label, areaCentiSqm: avg, areaPeriods: segs };
    });

    // Advances: what payments in force covered of operating and heating cost advances for months of the period.
    const rawTenancies = (
      await c.query<{ id: string; unitId: string; from: string; to: string | null; tenantCount: number; advances: string; heatingAdvances: string }>(
        `SELECT t.id, t.unit_id AS "unitId", lower(t.term)::text AS from, (upper(t.term) - 1)::text AS to,
                coalesce(
                  (SELECT o.persons FROM tenancy_occupants o WHERE o.tenancy_id = t.id AND o.valid @> greatest(lower(t.term), $2::date)),
                  (SELECT count(*)::int FROM tenancy_party p WHERE p.tenancy_id = t.id AND p.role = 'tenant')
                ) AS "tenantCount",
                (SELECT coalesce(sum(a.amount_cents), 0)::text FROM rent_charge ch
                 JOIN payment_allocation a ON a.charge_id = ch.id JOIN payment p ON p.id = a.payment_id AND p.reversal_entry_id IS NULL
                 WHERE ch.tenancy_id = t.id AND ch.kind = 'operating_cost_advance' AND ch.period_month BETWEEN $2::date AND $3::date) AS advances,
                (SELECT coalesce(sum(a.amount_cents), 0)::text FROM rent_charge ch
                 JOIN payment_allocation a ON a.charge_id = ch.id JOIN payment p ON p.id = a.payment_id AND p.reversal_entry_id IS NULL
                 WHERE ch.tenancy_id = t.id AND ch.kind = 'heating_cost_advance' AND ch.period_month BETWEEN $2::date AND $3::date) AS "heatingAdvances"
         FROM tenancy t WHERE t.unit_id = ANY($1::uuid[]) AND t.term && daterange($2::date, $3::date, '[]')
         ORDER BY lower(t.term), t.id`,
        [unitIds, from, to],
      )
    ).rows;

    const tenancyIds = rawTenancies.map((t) => t.id);
    const occRows =
      tenancyIds.length === 0
        ? []
        : (
            await c.query<{ tenancyId: string; persons: number; from: string; to: string | null }>(
              `SELECT tenancy_id AS "tenancyId", persons, lower(valid)::text AS from, (upper(valid) - 1)::text AS to
               FROM tenancy_occupants
               WHERE tenancy_id = ANY($1::uuid[]) AND valid && daterange($2::date, $3::date, '[]')
               ORDER BY tenancy_id, lower(valid)`,
              [tenancyIds, from, to],
            )
          ).rows;
    const occByTenancy = new Map<string, PersonPeriod[]>();
    for (const r of occRows) {
      const list = occByTenancy.get(r.tenancyId) ?? [];
      list.push({ from: r.from, to: r.to, persons: r.persons });
      occByTenancy.set(r.tenancyId, list);
    }

    const tenancies = rawTenancies.map((t) => {
      const segs = occByTenancy.get(t.id) ?? [];
      const activeFrom = t.from > from ? t.from : from;
      const activeTo = t.to !== null && t.to < to ? t.to : to;
      const activePeriod = { from: activeFrom, to: activeTo };
      const activeDays = overlapDays(activePeriod, activePeriod);
      const covered = segs.reduce((sum, s) => sum + overlapDays(activePeriod, s), 0);
      return {
        id: t.id,
        unitId: t.unitId,
        from: t.from,
        to: t.to,
        tenantCount: t.tenantCount,
        advancesPaidCents: BigInt(t.advances),
        heatingAdvancesPaidCents: BigInt(t.heatingAdvances),
        ...(segs.length > 1 && covered === activeDays ? { personPeriods: segs } : {}),
      };
    });

    // Costs: expense lines of the property with a category, filtered by payment date or service period.
    // Under service_period, lines spanning beyond the settlement period are prorated by overlapping days.
    const datePredicate =
      costBasis === "service_period"
        ? `((l.service_period IS NOT NULL AND l.service_period && daterange($2::date, $3::date, '[]'))
            OR (l.service_period IS NULL AND e.paid_on BETWEEN $2::date AND $3::date))`
        : `e.paid_on BETWEEN $2::date AND $3::date`;

    const rawLines = (
      await c.query<{
        category: OperatingCostCategoryKey;
        amount: string;
        hh: string;
        cr: string;
        spFrom: string | null;
        spTo: string | null;
      }>(
        `SELECT l.operating_cost_category AS category, l.amount_cents::text AS amount,
                l.section35a_household_cents::text AS hh, l.section35a_craftsman_cents::text AS cr,
                lower(l.service_period)::text AS "spFrom", (upper(l.service_period) - 1)::text AS "spTo"
         FROM expense_line l JOIN expense e ON e.id = l.expense_id
         WHERE l.property_id = $1 AND l.operating_cost_category IS NOT NULL
           AND e.reversal_entry_id IS NULL AND ${datePredicate}`,
        [propertyId, from, to],
      )
    ).rows;

    const prorate = (value: bigint, spFrom: string | null, spTo: string | null): bigint => {
      if (costBasis !== "service_period" || !spFrom || !spTo || value === 0n) return value;
      const sp = { from: spFrom, to: spTo };
      const totalDays = BigInt(daysInclusive(sp));
      const ovDays = BigInt(overlapDays(period, sp));
      if (ovDays >= totalDays) return value;
      return (value * ovDays * 2n + totalDays) / (totalDays * 2n);
    };

    const byCat = new Map<OperatingCostCategoryKey, { amountCents: bigint; lineCount: number; hh: bigint; cr: bigint }>();
    for (const r of rawLines) {
      const amount = prorate(BigInt(r.amount), r.spFrom, r.spTo);
      let hh = prorate(BigInt(r.hh), r.spFrom, r.spTo);
      let cr = prorate(BigInt(r.cr), r.spFrom, r.spTo);
      if (amount >= 0n && hh + cr > amount) {
        let overflow = hh + cr - amount;
        const cutCr = cr < overflow ? cr : overflow;
        cr -= cutCr;
        overflow -= cutCr;
        hh = hh > overflow ? hh - overflow : 0n;
      }
      const entry = byCat.get(r.category) ?? { amountCents: 0n, lineCount: 0, hh: 0n, cr: 0n };
      entry.amountCents += amount;
      entry.lineCount += 1;
      entry.hh += hh;
      entry.cr += cr;
      byCat.set(r.category, entry);
    }
    const sums = OPERATING_COST_CATEGORY_KEYS.filter((cat) => byCat.has(cat)).map((category) => {
      const e = byCat.get(category)!;
      return { category, amountCents: e.amountCents, lineCount: e.lineCount, section35aHouseholdCents: e.hh, section35aCraftsmanCents: e.cr };
    });
    const heating = (category: OperatingCostCategoryKey) => HEATING_CATEGORY_KEYS.includes(category);
    const consumptionByMeterKind = await loadUnitConsumption(c, unitIds, from, to);

    return {
      from,
      to,
      units,
      tenancies,
      costs: sums.filter((s) => !heating(s.category)),
      excluded: sums.filter((s) => heating(s.category)).map((s) => ({ category: s.category, amountCents: s.amountCents })),
      consumptionByMeterKind,
    };
  }
}
