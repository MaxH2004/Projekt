import { Injectable } from "@nestjs/common";
import type { Building, FederalState, Owner, Property, Unit, UnitAreaVersion, UnitUsage } from "@hv/contracts";
import { refreshDueDates, setValueFrom } from "@hv/db";
import type pg from "pg";
import { found, TenantDb } from "../../common/tenant-db.js";

const OWNER = `id, name, street, postal_code AS "postalCode", city, tax_id AS "taxId", email, phone`;
const PROPERTY = `id, name, ownership_form AS "ownershipForm", owner_id AS "ownerId"`;
type BuildingInput = { street: string; postalCode: string; city: string; state?: FederalState | null };
type OwnerInput = { name: string; street?: string | null; postalCode?: string | null; city?: string | null; taxId?: string | null; email?: string | null; phone?: string | null };

const BUILDING = `id, property_id AS "propertyId", street, postal_code AS "postalCode", city, state`;
// The area valid today; versions are kept in unit_area.
const UNIT = `u.id, u.building_id AS "buildingId", u.label, u.usage,
  (SELECT a.area_centi_sqm FROM unit_area a WHERE a.unit_id = u.id AND a.valid @> (now() AT TIME ZONE 'Europe/Berlin')::date) AS "areaCentiSqm",
  u.rooms_tenths AS "roomsTenths", u.co_ownership_numerator AS "coOwnershipNumerator", u.co_ownership_denominator AS "coOwnershipDenominator"`;

type PropertyRow = Omit<Property, "ownerId"> & { ownerId: string | null };
type UnitRow = Omit<Unit, "roomsTenths" | "coOwnershipNumerator" | "coOwnershipDenominator"> & {
  roomsTenths: number | null;
  coOwnershipNumerator: number | null;
  coOwnershipDenominator: number | null;
};

function formatProperty(row: PropertyRow): Property {
  return {
    id: row.id,
    name: row.name,
    ownershipForm: row.ownershipForm,
    ...(row.ownerId ? { ownerId: row.ownerId } : {}),
  };
}

function formatUnit(row: UnitRow): Unit {
  return {
    id: row.id,
    buildingId: row.buildingId,
    label: row.label,
    usage: row.usage,
    areaCentiSqm: row.areaCentiSqm,
    ...(row.roomsTenths !== null ? { roomsTenths: row.roomsTenths } : {}),
    ...(row.coOwnershipNumerator !== null && row.coOwnershipDenominator !== null
      ? { coOwnershipNumerator: row.coOwnershipNumerator, coOwnershipDenominator: row.coOwnershipDenominator }
      : {}),
  };
}

@Injectable()
export class PropertyService {
  constructor(private readonly db: TenantDb) {}

  listOwners(tenantId: string): Promise<Owner[]> {
    return this.db.run(tenantId, async (c) => (await c.query<Owner>(`SELECT ${OWNER} FROM owner ORDER BY name, id`)).rows);
  }

  createOwner(tenantId: string, input: OwnerInput): Promise<Owner> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<Owner>(
          `INSERT INTO owner (tenant_id, name, street, postal_code, city, tax_id, email, phone)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${OWNER}`,
          [tenantId, input.name, input.street ?? null, input.postalCode ?? null, input.city ?? null, input.taxId ?? null, input.email ?? null, input.phone ?? null],
        )
      ).rows[0]!,
    );
  }

  updateOwner(tenantId: string, id: string, input: OwnerInput): Promise<Owner> {
    return this.db.run(tenantId, async (c) =>
      found(
        (
          await c.query<Owner>(
            `UPDATE owner SET name = $2, street = $3, postal_code = $4, city = $5, tax_id = $6, email = $7, phone = $8
             WHERE id = $1 RETURNING ${OWNER}`,
            [id, input.name, input.street ?? null, input.postalCode ?? null, input.city ?? null, input.taxId ?? null, input.email ?? null, input.phone ?? null],
          )
        ).rows[0],
      ),
    );
  }

  deleteOwner(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("DELETE FROM owner WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  listProperties(tenantId: string): Promise<Property[]> {
    return this.db.run(tenantId, async (c) => (await c.query<PropertyRow>(`SELECT ${PROPERTY} FROM property ORDER BY name, id`)).rows.map(formatProperty));
  }

  createProperty(tenantId: string, input: { name: string; ownerId?: string | null }): Promise<Property> {
    return this.db.run(tenantId, async (c) => {
      if (input.ownerId) found((await c.query("SELECT 1 FROM owner WHERE id = $1", [input.ownerId])).rows[0]);
      const row = (
        await c.query<PropertyRow>(`INSERT INTO property (tenant_id, name, owner_id) VALUES ($1, $2, $3) RETURNING ${PROPERTY}`, [
          tenantId,
          input.name,
          input.ownerId ?? null,
        ])
      ).rows[0]!;
      return formatProperty(row);
    });
  }

  updateProperty(tenantId: string, id: string, input: { name: string; ownerId?: string | null }): Promise<Property> {
    return this.db.run(tenantId, async (c) => {
      if (input.ownerId) found((await c.query("SELECT 1 FROM owner WHERE id = $1", [input.ownerId])).rows[0]);
      const hasOwner = input.ownerId !== undefined;
      const row = found(
        (
          await c.query<PropertyRow>(
            `UPDATE property SET name = $2, owner_id = CASE WHEN $3 THEN $4 ELSE owner_id END WHERE id = $1 RETURNING ${PROPERTY}`,
            [id, input.name, hasOwner, input.ownerId ?? null],
          )
        ).rows[0],
      );
      return formatProperty(row);
    });
  }

  deleteProperty(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("DELETE FROM property WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  listBuildings(tenantId: string, propertyId: string): Promise<Building[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM property WHERE id = $1", [propertyId])).rows[0]);
      return (await c.query<Building>(`SELECT ${BUILDING} FROM building WHERE property_id = $1 ORDER BY street, id`, [propertyId])).rows;
    });
  }

  createBuilding(tenantId: string, propertyId: string, input: BuildingInput): Promise<Building> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<Building>(
          `INSERT INTO building (tenant_id, property_id, street, postal_code, city, state) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${BUILDING}`,
          [tenantId, propertyId, input.street, input.postalCode, input.city, input.state ?? null],
        )
      ).rows[0]!,
    );
  }

  /** A changed federal state changes the holidays, so the due dates of rent charges are recalculated. */
  updateBuilding(tenantId: string, id: string, input: BuildingInput): Promise<Building> {
    return this.db.run(tenantId, async (c) => {
      const building = found(
        (
          await c.query<Building>(`UPDATE building SET street = $2, postal_code = $3, city = $4, state = $5 WHERE id = $1 RETURNING ${BUILDING}`, [
            id,
            input.street,
            input.postalCode,
            input.city,
            input.state ?? null,
          ])
        ).rows[0],
      );
      await refreshDueDates(c, id);
      return building;
    });
  }

  deleteBuilding(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("DELETE FROM building WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  listUnits(tenantId: string, buildingId: string): Promise<Unit[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM building WHERE id = $1", [buildingId])).rows[0]);
      return (await c.query<UnitRow>(`SELECT ${UNIT} FROM unit u WHERE u.building_id = $1 ORDER BY u.label, u.id`, [buildingId])).rows.map(formatUnit);
    });
  }

  createUnit(
    tenantId: string,
    buildingId: string,
    input: {
      label: string;
      usage: UnitUsage;
      area?: { areaCentiSqm: number; validFrom: string };
      roomsTenths?: number | null;
      coOwnershipNumerator?: number | null;
      coOwnershipDenominator?: number | null;
    },
  ): Promise<Unit> {
    return this.db.run(tenantId, async (c) => {
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO unit (tenant_id, building_id, label, usage, rooms_tenths, co_ownership_numerator, co_ownership_denominator)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [
            tenantId,
            buildingId,
            input.label,
            input.usage,
            input.roomsTenths ?? null,
            input.coOwnershipNumerator ?? null,
            input.coOwnershipDenominator ?? null,
          ],
        )
      ).rows[0]!.id;
      if (input.area) await this.writeArea(c, tenantId, id, input.area);
      return this.readUnit(c, id);
    });
  }

  /** A new usage applies to postings made from then on; earlier entries stay as they were booked. */
  updateUnit(
    tenantId: string,
    id: string,
    input: {
      label: string;
      usage?: UnitUsage;
      roomsTenths?: number | null;
      coOwnershipNumerator?: number | null;
      coOwnershipDenominator?: number | null;
    },
  ): Promise<Unit> {
    return this.db.run(tenantId, async (c) => {
      const hasRooms = input.roomsTenths !== undefined;
      const hasCo = input.coOwnershipNumerator !== undefined || input.coOwnershipDenominator !== undefined;
      found(
        (
          await c.query(
            `UPDATE unit
             SET label = $2,
                 usage = coalesce($3, usage),
                 rooms_tenths = CASE WHEN $4 THEN $5 ELSE rooms_tenths END,
                 co_ownership_numerator = CASE WHEN $6 THEN $7 ELSE co_ownership_numerator END,
                 co_ownership_denominator = CASE WHEN $6 THEN $8 ELSE co_ownership_denominator END
             WHERE id = $1 RETURNING id`,
            [
              id,
              input.label,
              input.usage ?? null,
              hasRooms,
              input.roomsTenths ?? null,
              hasCo,
              input.coOwnershipNumerator ?? null,
              input.coOwnershipDenominator ?? null,
            ],
          )
        ).rows[0],
      );
      return this.readUnit(c, id);
    });
  }

  /** Deletes the unit with its area history. Fails with `conflict` while tenancies or meters refer to it. */
  deleteUnit(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      await c.query("DELETE FROM unit_area WHERE unit_id = $1", [id]);
      found((await c.query("DELETE FROM unit WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  setUnitArea(tenantId: string, unitId: string, input: { areaCentiSqm: number; validFrom: string }): Promise<UnitAreaVersion[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM unit WHERE id = $1 FOR UPDATE", [unitId])).rows[0]);
      await this.writeArea(c, tenantId, unitId, input);
      return this.readAreas(c, unitId);
    });
  }

  listUnitAreas(tenantId: string, unitId: string): Promise<UnitAreaVersion[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM unit WHERE id = $1", [unitId])).rows[0]);
      return this.readAreas(c, unitId);
    });
  }

  private writeArea(c: pg.PoolClient, tenantId: string, unitId: string, area: { areaCentiSqm: number; validFrom: string }): Promise<void> {
    return setValueFrom(c, tenantId, { table: "unit_area", key: { unit_id: unitId }, valueColumn: "area_centi_sqm" }, area.areaCentiSqm, area.validFrom);
  }

  private async readUnit(c: pg.PoolClient, id: string): Promise<Unit> {
    return formatUnit(found((await c.query<UnitRow>(`SELECT ${UNIT} FROM unit u WHERE u.id = $1`, [id])).rows[0]));
  }

  private async readAreas(c: pg.PoolClient, unitId: string): Promise<UnitAreaVersion[]> {
    return (
      await c.query<UnitAreaVersion>(
        `SELECT area_centi_sqm AS "areaCentiSqm", lower(valid)::text AS "validFrom", (upper(valid) - 1)::text AS "validTo"
         FROM unit_area WHERE unit_id = $1 ORDER BY lower(valid)`,
        [unitId],
      )
    ).rows;
  }
}
