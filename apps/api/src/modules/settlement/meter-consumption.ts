import type { Meter, OperatingCostCategoryKey } from "@hv/contracts";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";

export type MeterKind = Meter["kind"];

/** Default meter kind mapped to an operating cost category when key === "consumption". */
export function defaultMeterKind(category: OperatingCostCategoryKey): MeterKind | null {
  switch (category) {
    case "water_supply":
    case "drainage":
      return "water_cold";
    case "hot_water":
      return "water_hot";
    case "heating":
    case "combined_heating_hot_water":
      return "heat";
    case "lighting":
      return "electricity";
    default:
      return null;
  }
}

/** Parses a decimal meter reading string ("1234.5") into exact milli-units (1234500n). */
function toMilliUnits(value: string): bigint {
  const [intPart, fracPart = ""] = value.split(".");
  return BigInt(intPart!) * 1000n + BigInt(fracPart.padEnd(3, "0").slice(0, 3));
}

/** Normalizes compatible meter measures to a canonical base unit and factor (e.g. MWh -> kWh × 1000). */
function normalizeMeasure(measure: string): { canonical: string; scale: bigint } {
  if (measure === "MWh") return { canonical: "kWh", scale: 1000n };
  return { canonical: measure, scale: 1n };
}

interface MeterReadingRow {
  readonly unitId: string;
  readonly meterId: string;
  readonly kind: MeterKind;
  readonly measure: string;
  readonly replacedOn: string | null;
  readonly replacedByOn: string | null;
  readonly readingDate: string | null;
  readonly value: string | null;
}

/**
 * Computes total consumption in normalized milli-units for each unit and meter
 * kind over `[from, to]`. Excludes meters replaced on or before `from` and
 * meters installed on or after `to`, invalidates any (kind, unit) where an
 * active meter lacks two distinct readings (`start.date < end.date`),
 * normalizes MWh to kWh, and rejects incompatible measures within the same kind.
 */
export async function loadUnitConsumption(
  c: pg.PoolClient,
  unitIds: readonly string[],
  from: string,
  to: string,
): Promise<ReadonlyMap<MeterKind, Readonly<Record<string, bigint>>>> {
  if (unitIds.length === 0) return new Map();
  const rows = (
    await c.query<MeterReadingRow>(
      `SELECT m.unit_id AS "unitId", m.id AS "meterId", m.kind, m.measure,
              m.replaced_on::text AS "replacedOn",
              (SELECT rep.replaced_on::text FROM meter rep WHERE rep.replaced_meter_id = m.id) AS "replacedByOn",
              r.reading_date::text AS "readingDate", trim_scale(r.value)::text AS value
       FROM meter m
       LEFT JOIN meter_reading r ON r.meter_id = m.id AND r.reading_date <= $2::date
       WHERE m.unit_id = ANY($1::uuid[])
       ORDER BY m.kind, m.unit_id, m.id, r.reading_date`,
      [unitIds, to],
    )
  ).rows;

  // Group readings per active meter.
  const byMeter = new Map<
    string,
    { kind: MeterKind; unitId: string; measure: string; readings: { date: string; milli: bigint }[] }
  >();
  for (const r of rows) {
    // Meters replaced on or before `from` belong to earlier periods; meters installed on/after `to` cannot have consumption in [from, to].
    if (r.replacedByOn !== null && r.replacedByOn <= from) continue;
    if (r.replacedOn !== null && r.replacedOn >= to) continue;
    const entry = byMeter.get(r.meterId) ?? { kind: r.kind, unitId: r.unitId, measure: r.measure, readings: [] };
    if (r.readingDate !== null && r.value !== null) {
      entry.readings.push({ date: r.readingDate, milli: toMilliUnits(r.value) });
    }
    byMeter.set(r.meterId, entry);
  }

  const totals = new Map<MeterKind, Record<string, bigint>>();
  const canonicalByKind = new Map<MeterKind, string>();
  const incompatibleKinds = new Set<MeterKind>();
  const incompleteUnits = new Set<string>();

  for (const { kind, unitId, measure, readings } of byMeter.values()) {
    // Find start reading: latest reading <= from, else earliest reading inside [from, to].
    let start: { date: string; milli: bigint } | undefined;
    for (const r of readings) {
      if (r.date <= from) start = r;
      else if (!start) {
        start = r;
        break;
      }
    }
    const end = readings[readings.length - 1];
    // Every active meter in the unit/chain must have two distinct readings covering [from, to].
    if (!start || !end || end.date < from || start.date >= end.date) {
      incompleteUnits.add(`${kind}:${unitId}`);
      continue;
    }
    const rawDelta = end.milli - start.milli;
    if (rawDelta < 0n) throw new ApiError("validation_failed", ["meters"]);

    const { canonical, scale } = normalizeMeasure(measure);
    const seenCanonical = canonicalByKind.get(kind);
    if (seenCanonical && seenCanonical !== canonical) {
      incompatibleKinds.add(kind);
      continue;
    }
    canonicalByKind.set(kind, canonical);

    const perUnit = totals.get(kind) ?? {};
    perUnit[unitId] = (perUnit[unitId] ?? 0n) + rawDelta * scale;
    totals.set(kind, perUnit);
  }
  for (const bad of incompatibleKinds) totals.delete(bad);
  for (const key of incompleteUnits) {
    const sep = key.indexOf(":");
    const kind = key.slice(0, sep) as MeterKind;
    const unitId = key.slice(sep + 1);
    const perUnit = totals.get(kind);
    if (perUnit) {
      delete perUnit[unitId];
      if (Object.keys(perUnit).length === 0) totals.delete(kind);
    }
  }
  return totals;
}
