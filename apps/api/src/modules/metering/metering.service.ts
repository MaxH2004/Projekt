import { Injectable } from "@nestjs/common";
import type { Meter, MeterReading } from "@hv/contracts";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";

const METER = `id, unit_id AS "unitId", building_id AS "buildingId", kind, measure, serial_number AS "serialNumber",
  replaced_meter_id AS "replacedMeterId", replaced_on::text AS "replacedOn"`;
// trim_scale drops trailing zeros, so "1234.500" is reported as "1234.5".
const READING = `id, reading_date::text AS "readingDate", trim_scale(value)::text AS value`;

type MeterRow = Omit<Meter, "replacedMeterId" | "replacedOn"> & {
  replacedMeterId: string | null;
  replacedOn: string | null;
};

function formatMeter(row: MeterRow): Meter {
  return {
    id: row.id,
    unitId: row.unitId,
    buildingId: row.buildingId,
    kind: row.kind,
    measure: row.measure,
    serialNumber: row.serialNumber,
    ...(row.replacedMeterId ? { replacedMeterId: row.replacedMeterId } : {}),
    ...(row.replacedOn ? { replacedOn: row.replacedOn } : {}),
  };
}

export interface MeterInput {
  unitId?: string | null;
  buildingId?: string | null;
  kind: Meter["kind"];
  measure: Meter["measure"];
  serialNumber: string;
}

@Injectable()
export class MeteringService {
  constructor(private readonly db: TenantDb) {}

  listMeters(tenantId: string, filter: { unitId?: string; buildingId?: string }): Promise<Meter[]> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<MeterRow>(
          `SELECT ${METER} FROM meter
           WHERE ($1::uuid IS NULL OR unit_id = $1) AND ($2::uuid IS NULL OR building_id = $2)
           ORDER BY kind, serial_number, id`,
          [filter.unitId ?? null, filter.buildingId ?? null],
        )
      ).rows.map(formatMeter),
    );
  }

  createMeter(tenantId: string, input: MeterInput): Promise<Meter> {
    return this.db.run(tenantId, async (c) =>
      formatMeter(
        (
          await c.query<MeterRow>(
            `INSERT INTO meter (tenant_id, unit_id, building_id, kind, measure, serial_number)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${METER}`,
            [tenantId, input.unitId ?? null, input.buildingId ?? null, input.kind, input.measure, input.serialNumber],
          )
        ).rows[0]!,
      ),
    );
  }

  /**
   * Replaces a meter on `replacedOn`: records the final reading on the old meter,
   * creates the replacement meter linked via `replaced_meter_id` and records its
   * initial reading so historical consumption stays continuous across swaps.
   */
  replaceMeter(
    tenantId: string,
    meterId: string,
    input: { serialNumber: string; replacedOn: string; finalReading: string; initialReading: string },
  ): Promise<Meter> {
    return this.db.run(tenantId, async (c) => {
      const old = found((await c.query<MeterRow>(`SELECT ${METER} FROM meter WHERE id = $1 FOR UPDATE`, [meterId])).rows[0]);
      const alreadyReplaced = (await c.query("SELECT 1 FROM meter WHERE replaced_meter_id = $1", [meterId])).rowCount ?? 0;
      if (alreadyReplaced > 0) throw new ApiError("conflict");
      if (old.replacedOn && input.replacedOn <= old.replacedOn) {
        throw new ApiError("validation_failed", ["replacedOn"]);
      }

      // Final reading on old meter must be plausible (never lower than any reading <= replacedOn) and have no later readings.
      const { implausible } = (
        await c.query<{ implausible: boolean }>(
          `SELECT EXISTS (SELECT FROM meter_reading WHERE meter_id = $1 AND reading_date <= $2 AND value > $3::numeric)
               OR EXISTS (SELECT FROM meter_reading WHERE meter_id = $1 AND reading_date > $2) AS implausible`,
          [meterId, input.replacedOn, input.finalReading],
        )
      ).rows[0]!;
      if (implausible) throw new ApiError("reading_not_plausible", ["finalReading"]);

      await c.query(
        `INSERT INTO meter_reading (tenant_id, meter_id, reading_date, value)
         VALUES ($1, $2, $3, $4::numeric)
         ON CONFLICT (meter_id, reading_date) DO UPDATE SET value = EXCLUDED.value`,
        [tenantId, meterId, input.replacedOn, input.finalReading],
      );

      const replacement = (
        await c.query<MeterRow>(
          `INSERT INTO meter (tenant_id, unit_id, building_id, kind, measure, serial_number, replaced_meter_id, replaced_on)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${METER}`,
          [tenantId, old.unitId, old.buildingId, old.kind, old.measure, input.serialNumber, meterId, input.replacedOn],
        )
      ).rows[0]!;

      await c.query(
        `INSERT INTO meter_reading (tenant_id, meter_id, reading_date, value) VALUES ($1, $2, $3, $4::numeric)`,
        [tenantId, replacement.id, input.replacedOn, input.initialReading],
      );

      return formatMeter(replacement);
    });
  }

  /** Deletes the meter with its readings. */
  deleteMeter(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      await c.query("DELETE FROM meter_reading WHERE meter_id = $1", [id]);
      found((await c.query("DELETE FROM meter WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  listReadings(tenantId: string, meterId: string): Promise<MeterReading[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM meter WHERE id = $1", [meterId])).rows[0]);
      return (await c.query<MeterReading>(`SELECT ${READING} FROM meter_reading WHERE meter_id = $1 ORDER BY reading_date`, [meterId])).rows;
    });
  }

  /** One reading per meter and day; a second one for the same day is a `conflict`. */
  addReading(tenantId: string, meterId: string, input: { readingDate: string; value: string }): Promise<MeterReading> {
    return this.db.run(tenantId, async (c) => {
      // Checked first: the one-per-day constraint looks across tenants. The lock
      // keeps two readings of the same meter from passing the check together.
      const meter = found(
        (
          await c.query<{ replacedOn: string | null; replacedByOn: string | null }>(
            `SELECT m.replaced_on::text AS "replacedOn",
                    (SELECT r.replaced_on::text FROM meter r WHERE r.replaced_meter_id = m.id) AS "replacedByOn"
             FROM meter m WHERE m.id = $1 FOR UPDATE`,
            [meterId],
          )
        ).rows[0],
      );
      if ((meter.replacedOn && input.readingDate < meter.replacedOn) || (meter.replacedByOn && input.readingDate > meter.replacedByOn)) {
        throw new ApiError("validation_failed", ["readingDate"]);
      }
      // A meter only counts up: a reading lies between the one before and the one after.
      const { implausible } = (
        await c.query<{ implausible: boolean }>(
          `SELECT EXISTS (SELECT FROM meter_reading WHERE meter_id = $1 AND reading_date < $2 AND value > $3::numeric)
               OR EXISTS (SELECT FROM meter_reading WHERE meter_id = $1 AND reading_date > $2 AND value < $3::numeric) AS implausible`,
          [meterId, input.readingDate, input.value],
        )
      ).rows[0]!;
      if (implausible) throw new ApiError("reading_not_plausible", ["value"]);
      return (
        await c.query<MeterReading>(
          `INSERT INTO meter_reading (tenant_id, meter_id, reading_date, value) VALUES ($1, $2, $3, $4::numeric) RETURNING ${READING}`,
          [tenantId, meterId, input.readingDate, input.value],
        )
      ).rows[0]!;
    });
  }

  deleteReading(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      const target = found((await c.query<{ meterId: string }>('SELECT meter_id AS "meterId" FROM meter_reading WHERE id = $1', [id])).rows[0]);
      // Serialize with replaceMeter / addReading on the parent meter before evaluating swap boundaries.
      await c.query("SELECT 1 FROM meter WHERE id = $1 FOR UPDATE", [target.meterId]);
      const row = found(
        (
          await c.query<{ isSwapBoundary: boolean }>(
            `SELECT (m.replaced_on = r.reading_date
                     OR EXISTS (SELECT FROM meter rep WHERE rep.replaced_meter_id = m.id AND rep.replaced_on = r.reading_date)) AS "isSwapBoundary"
             FROM meter_reading r JOIN meter m ON m.id = r.meter_id WHERE r.id = $1 FOR UPDATE OF r`,
            [id],
          )
        ).rows[0],
      );
      if (row.isSwapBoundary) throw new ApiError("conflict");
      await c.query("DELETE FROM meter_reading WHERE id = $1", [id]);
    });
  }
}
