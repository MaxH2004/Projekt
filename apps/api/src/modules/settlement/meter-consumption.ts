import type { Meter, OperatingCostCategoryKey } from "@hv/contracts";
import type pg from "pg";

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

interface MeterReadingRow {
  readonly unitId: string;
  readonly meterId: string;
  readonly kind: MeterKind;
  readonly readingDate: string;
  readonly value: string;
}

/**
 * Computes total consumption in milli-units for each unit and meter kind over
 * `[from, to]`. Each meter's readings within the window (including the latest
 * reading on or before `from` as the start anchor) contribute `(last - first)`,
 * so replaced meters linked via `replaced_meter_id` sum seamlessly across swaps.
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
      `SELECT m.unit_id AS "unitId", m.id AS "meterId", m.kind, r.reading_date::text AS "readingDate", trim_scale(r.value)::text AS value
       FROM meter m
       JOIN meter_reading r ON r.meter_id = m.id
       WHERE m.unit_id = ANY($1::uuid[]) AND r.reading_date <= $2::date
       ORDER BY m.kind, m.unit_id, m.id, r.reading_date`,
      [unitIds, to],
    )
  ).rows;

  // Group readings per (kind, unitId, meterId).
  const byMeter = new Map<string, { kind: MeterKind; unitId: string; readings: { date: string; milli: bigint }[] }>();
  for (const r of rows) {
    const entry = byMeter.get(r.meterId) ?? { kind: r.kind, unitId: r.unitId, readings: [] };
    entry.readings.push({ date: r.readingDate, milli: toMilliUnits(r.value) });
    byMeter.set(r.meterId, entry);
  }

  const totals = new Map<MeterKind, Record<string, bigint>>();
  for (const { kind, unitId, readings } of byMeter.values()) {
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
    if (!start || !end || end.date < from) continue;
    const delta = end.milli - start.milli;
    if (delta < 0n) continue;
    const perUnit = totals.get(kind) ?? {};
    perUnit[unitId] = (perUnit[unitId] ?? 0n) + delta;
    totals.set(kind, perUnit);
  }
  return totals;
}
