import { Injectable } from "@nestjs/common";
import type { DepositInterest, IndexAdjustmentResult, Person, ProrationMethod, RentChangeMode, RentComponentKind, RentIncreaseBasis, Tenancy } from "@hv/contracts";
import { correctCharges, ENTRY_DESCRIPTION, POSTING_ACCOUNTS, postJournalEntry, reverseJournalEntry, setValueFrom, todayInGermany } from "@hv/db";
import { addMonths } from "@hv/settlement-engine";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { found, TenantDb } from "../../common/tenant-db.js";

/** Converts a decimal string with up to 3 decimals (e.g. "119.4") into exact milli-units (119400n). */
function toMilli(decimal: string): bigint {
  const [intPart, fracPart = ""] = decimal.split(".");
  return BigInt(intPart!) * 1000n + BigInt(fracPart.padEnd(3, "0").slice(0, 3));
}

const PERSON = `id, kind, given_name AS "givenName", family_name AS "familyName", company_name AS "companyName", email, phone`;

export type PersonInput =
  | { kind: "natural"; givenName?: string | null; familyName: string; email?: string | null; phone?: string | null }
  | { kind: "legal"; companyName: string; email?: string | null; phone?: string | null };

export interface TenancyInput {
  unitId: string;
  startDate: string;
  endDate?: string | null;
  rentType: Tenancy["rentType"];
  proration: Tenancy["proration"];
  personIds: string[];
  baseRentCents: number;
  operatingCostAdvanceCents: number;
  heatingCostAdvanceCents: number;
}

const personColumns = (input: PersonInput) => [
  input.kind,
  input.kind === "natural" ? (input.givenName ?? null) : null,
  input.kind === "natural" ? input.familyName : null,
  input.kind === "legal" ? input.companyName : null,
  input.email ?? null,
  input.phone ?? null,
];

@Injectable()
export class TenancyService {
  constructor(private readonly db: TenantDb) {}

  listPersons(tenantId: string): Promise<Person[]> {
    return this.db.run(tenantId, async (c) =>
      (await c.query<Person>(`SELECT ${PERSON} FROM person ORDER BY coalesce(family_name, company_name), given_name, id`)).rows,
    );
  }

  createPerson(tenantId: string, input: PersonInput): Promise<Person> {
    return this.db.run(tenantId, async (c) =>
      (
        await c.query<Person>(
          `INSERT INTO person (tenant_id, kind, given_name, family_name, company_name, email, phone)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${PERSON}`,
          [tenantId, ...personColumns(input)],
        )
      ).rows[0]!,
    );
  }

  updatePerson(tenantId: string, id: string, input: PersonInput): Promise<Person> {
    return this.db.run(tenantId, async (c) =>
      found(
        (
          await c.query<Person>(
            `UPDATE person SET kind = $2, given_name = $3, family_name = $4, company_name = $5, email = $6, phone = $7
             WHERE id = $1 RETURNING ${PERSON}`,
            [id, ...personColumns(input)],
          )
        ).rows[0],
      ),
    );
  }

  deletePerson(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("DELETE FROM person WHERE id = $1 RETURNING id", [id])).rows[0]);
    });
  }

  /** Creates the tenancy with its parties and the rent valid from the first day. */
  createTenancy(tenantId: string, input: TenancyInput): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      // Checked first: the overlap constraint looks across tenants, so without
      // this a foreign unit id would answer `conflict` instead of `not_found`.
      found((await c.query("SELECT 1 FROM unit WHERE id = $1 FOR SHARE", [input.unitId])).rows[0]);
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO tenancy (tenant_id, unit_id, term, rent_type, proration)
           VALUES ($1, $2, daterange($3::date, $4::date + 1), $5, $6) RETURNING id`,
          [tenantId, input.unitId, input.startDate, input.endDate ?? null, input.rentType, input.proration],
        )
      ).rows[0]!.id;
      for (const personId of input.personIds) {
        await c.query("INSERT INTO tenancy_party (tenant_id, tenancy_id, person_id) VALUES ($1, $2, $3)", [tenantId, id, personId]);
      }
      const components: [RentComponentKind, number][] = [
        ["base_rent", input.baseRentCents],
        ["operating_cost_advance", input.operatingCostAdvanceCents],
        ["heating_cost_advance", input.heatingCostAdvanceCents],
      ];
      for (const [kind, amount] of components) {
        if (kind === "base_rent" || amount > 0) await this.writeRent(c, tenantId, id, kind, amount, input.startDate);
      }
      return found((await this.read(c, "t.id = $2", [input.startDate, id]))[0]);
    });
  }

  /** Tenancies with the rent valid on `on`, optionally for one unit. */
  listTenancies(tenantId: string, on: string, unitId?: string): Promise<Tenancy[]> {
    return this.db.run(tenantId, (c) => (unitId ? this.read(c, "t.unit_id = $2", [on, unitId]) : this.read(c, "true", [on])));
  }

  /**
   * Sets the last day of the tenancy. Rent and occupant values after that day
   * are removed or cut off, so nothing remains dated beyond the tenancy.
   * Charges already created are corrected.
   */
  endTenancy(tenantId: string, id: string, endDate: string): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      const row = found((await c.query<{ before_start: boolean }>("SELECT $2::date < lower(term) AS before_start FROM tenancy WHERE id = $1 FOR UPDATE", [id, endDate])).rows[0]);
      if (row.before_start) throw new ApiError("validation_failed", ["endDate"]);
      await c.query("UPDATE tenancy SET term = daterange(lower(term), $2::date + 1) WHERE id = $1", [id, endDate]);
      for (const table of ["rent_component", "tenancy_occupants"]) {
        await c.query(`DELETE FROM ${table} WHERE tenancy_id = $1 AND lower(valid) > $2::date`, [id, endDate]);
        await c.query(
          `UPDATE ${table} SET valid = daterange(lower(valid), $2::date + 1)
           WHERE tenancy_id = $1 AND (upper(valid) IS NULL OR upper(valid) > $2::date + 1)`,
          [id, endDate],
        );
      }
      await correctCharges(c, tenantId, id, todayInGermany());
      return found((await this.read(c, "t.id = $2", [endDate, id]))[0]);
    });
  }

  /**
   * Deletes a tenancy entered by mistake. Refused once anything refers to it:
   * charges, payments, documents, settlements.
   */
  deleteTenancy(tenantId: string, id: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1 FOR UPDATE", [id])).rows[0]);
      const { used } = (
        await c.query<{ used: boolean }>(
          `SELECT EXISTS (SELECT FROM rent_charge WHERE tenancy_id = $1) OR EXISTS (SELECT FROM payment WHERE tenancy_id = $1)
               OR EXISTS (SELECT FROM document WHERE tenancy_id = $1) OR EXISTS (SELECT FROM settlement_statement WHERE tenancy_id = $1)
               OR EXISTS (SELECT FROM credit_refund WHERE tenancy_id = $1) OR EXISTS (SELECT FROM deposit_interest WHERE tenancy_id = $1) AS used`,
          [id],
        )
      ).rows[0]!;
      if (used) throw new ApiError("conflict");
      for (const table of ["tenancy_occupants", "rent_component", "tenancy_party"]) await c.query(`DELETE FROM ${table} WHERE tenancy_id = $1`, [id]);
      await c.query("DELETE FROM tenancy WHERE id = $1", [id]);
    });
  }

  setDeposit(tenantId: string, id: string, input: { depositCents: number | null; depositHeld?: string | null }): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("UPDATE tenancy SET deposit_cents = $2, deposit_held = $3 WHERE id = $1 RETURNING id", [id, input.depositCents, input.depositHeld ?? null])).rows[0]);
      return found((await this.read(c, "t.id = $2", [todayInGermany(), id]))[0]);
    });
  }

  /** Number of people living in the unit from `validFrom` on. */
  setOccupants(tenantId: string, id: string, input: { persons: number; validFrom: string }): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      const row = found((await c.query<{ inside: boolean }>("SELECT term @> $2::date AS inside FROM tenancy WHERE id = $1 FOR UPDATE", [id, input.validFrom])).rows[0]);
      if (!row.inside) throw new ApiError("validation_failed", ["validFrom"]);
      await setValueFrom(c, tenantId, { table: "tenancy_occupants", key: { tenancy_id: id }, valueColumn: "persons" }, input.persons, input.validFrom);
      return found((await this.read(c, "t.id = $2", [input.validFrom, id]))[0]);
    });
  }

  /**
   * Changes one rent component from `validFrom` on; earlier amounts stay as they were.
   * Charges already created are corrected. In "increase" mode (L4 proposal), past dates
   * are refused because rent increases generally do not take effect retroactively.
   */
  changeRent(
    tenantId: string,
    id: string,
    change: { kind: RentComponentKind; amountCents: number; validFrom: string; mode?: RentChangeMode; legalBasis?: RentIncreaseBasis },
  ): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      const row = found(
        (
          await c.query<{ inside: boolean; rentType: string }>(
            `SELECT term @> $2::date AS inside, rent_type AS "rentType" FROM tenancy WHERE id = $1 FOR UPDATE`,
            [id, change.validFrom],
          )
        ).rows[0],
      );
      if (!row.inside) throw new ApiError("validation_failed", ["validFrom"]);
      if (change.mode === "increase") {
        if (change.validFrom < todayInGermany()) {
          throw new ApiError("validation_failed", ["validFrom"]);
        }
        if (change.legalBasis === "comparison_rent" && (row.rentType === "graduated" || row.rentType === "indexed")) {
          throw new ApiError("validation_failed", ["legalBasis"]);
        }
        const current = (
          await c.query<{ amount: string }>(
            `SELECT amount_cents::text AS amount FROM rent_component WHERE tenancy_id = $1 AND kind = $2 AND valid @> $3::date LIMIT 1`,
            [id, change.kind, change.validFrom],
          )
        ).rows[0];
        if (current && BigInt(change.amountCents) <= BigInt(current.amount)) {
          throw new ApiError("validation_failed", ["amountCents"]);
        }
      }
      await this.writeRent(c, tenantId, id, change.kind, change.amountCents, change.validFrom);
      // Charges already created for months from validFrom on follow the new amount.
      await correctCharges(c, tenantId, id, todayInGermany());
      return found((await this.read(c, "t.id = $2", [change.validFrom, id]))[0]);
    });
  }

  /**
   * Schedules graduated base rent steps (§ 557a BGB). Each step must lie at least
   * 12 months after the start of the tenancy and after every neighbouring step,
   * and must strictly increase base rent.
   */
  scheduleGraduatedSteps(tenantId: string, id: string, steps: readonly { validFrom: string; amountCents: number }[]): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      const t = found(
        (
          await c.query<{ rentType: string; startDate: string; endDate: string | null }>(
            `SELECT rent_type AS "rentType", lower(term)::text AS "startDate", (upper(term) - 1)::text AS "endDate"
             FROM tenancy WHERE id = $1 FOR UPDATE`,
            [id],
          )
        ).rows[0],
      );
      if (t.rentType !== "graduated") throw new ApiError("validation_failed", ["rentType"]);

      const existing = (
        await c.query<{ validFrom: string; amountCents: string }>(
          `SELECT lower(valid)::text AS "validFrom", amount_cents::text AS "amountCents"
           FROM rent_component WHERE tenancy_id = $1 AND kind = 'base_rent' ORDER BY lower(valid)`,
          [id],
        )
      ).rows;
      const effectiveExisting: [string, bigint][] = [];
      for (const e of existing) {
        const amt = BigInt(e.amountCents);
        if (effectiveExisting.length === 0 || effectiveExisting[effectiveExisting.length - 1]![1] !== amt) {
          effectiveExisting.push([e.validFrom, amt]);
        }
      }
      const merged = new Map<string, bigint>(effectiveExisting);
      const seenStepDates = new Set<string>();
      const sorted = [...steps].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
      for (const step of sorted) {
        if (seenStepDates.has(step.validFrom)) throw new ApiError("validation_failed", ["steps"]);
        seenStepDates.add(step.validFrom);
        if (step.validFrom <= t.startDate) throw new ApiError("validation_failed", ["steps"]);
        if (t.endDate && step.validFrom > t.endDate) throw new ApiError("validation_failed", ["steps"]);
        merged.set(step.validFrom, BigInt(step.amountCents));
      }
      const timeline = [...merged.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (let i = 1; i < timeline.length; i++) {
        const [prevDate, prevAmount] = timeline[i - 1]!;
        const [currDate, currAmount] = timeline[i]!;
        if (currDate < addMonths(prevDate, 12)) throw new ApiError("validation_failed", ["steps"]);
        if (currAmount <= prevAmount) throw new ApiError("validation_failed", ["steps"]);
      }
      for (const step of sorted) {
        await this.writeRent(c, tenantId, id, "base_rent", step.amountCents, step.validFrom);
      }
      await correctCharges(c, tenantId, id, todayInGermany());
      return found((await this.read(c, "t.id = $2", [todayInGermany(), id]))[0]);
    });
  }

  /** Records the consumer price index (VPI) baseline for an indexed tenancy (§ 557b BGB). */
  setIndexBase(tenantId: string, id: string, input: { baseCpi: string; baseDate: string }): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      const t = found(
        (
          await c.query<{ rentType: string; afterEnd: boolean }>(
            `SELECT rent_type AS "rentType", (upper(term) IS NOT NULL AND $2::date >= upper(term)) AS "afterEnd"
             FROM tenancy WHERE id = $1 FOR UPDATE`,
            [id, input.baseDate],
          )
        ).rows[0],
      );
      if (t.rentType !== "indexed") throw new ApiError("validation_failed", ["rentType"]);
      if (t.afterEnd) throw new ApiError("validation_failed", ["baseDate"]);
      await c.query("UPDATE tenancy SET index_base_cpi = $2::numeric, index_base_date = $3::date WHERE id = $1", [id, input.baseCpi, input.baseDate]);
      return found((await this.read(c, "t.id = $2", [todayInGermany(), id]))[0]);
    });
  }

  /**
   * Calculates (and optionally applies) an indexed rent adjustment under § 557b BGB.
   * Enforces the statutory 12-month waiting period since `index_base_date` and any
   * intervening base rent change, and refuses truncating future base rent rows.
   */
  adjustIndexedRent(
    tenantId: string,
    id: string,
    input: { currentCpi: string; effectiveDate: string; apply: boolean },
  ): Promise<IndexAdjustmentResult> {
    return this.db.run(tenantId, async (c) => {
      const t = found(
        (
          await c.query<{ rentType: string; baseCpi: string | null; baseDate: string | null; inside: boolean }>(
            `SELECT rent_type AS "rentType", trim_scale(index_base_cpi)::text AS "baseCpi",
                    index_base_date::text AS "baseDate", term @> $2::date AS inside
             FROM tenancy WHERE id = $1 FOR UPDATE`,
            [id, input.effectiveDate],
          )
        ).rows[0],
      );
      if (t.rentType !== "indexed") throw new ApiError("validation_failed", ["rentType"]);
      if (!t.baseCpi || !t.baseDate) throw new ApiError("validation_failed", ["baseCpi"]);

      const prevRow = (
        await c.query<{ amount: string; validFrom: string }>(
          `SELECT amount_cents::text AS amount, lower(valid)::text AS "validFrom" FROM rent_component
           WHERE tenancy_id = $1 AND kind = 'base_rent' AND valid @> $2::date LIMIT 1`,
          [id, input.effectiveDate],
        )
      ).rows[0];
      if (!prevRow) throw new ApiError("validation_failed", ["effectiveDate"]);
      const waitAnchor = prevRow.validFrom > t.baseDate ? prevRow.validFrom : t.baseDate;
      if (!t.inside || input.effectiveDate < addMonths(waitAnchor, 12)) {
        throw new ApiError("validation_failed", ["effectiveDate"]);
      }

      const previousRentCents = Number(BigInt(prevRow.amount));
      const baseMilli = toMilli(t.baseCpi);
      const currMilli = toMilli(input.currentCpi);
      const newRentCents = Number((BigInt(previousRentCents) * currMilli * 2n + baseMilli) / (baseMilli * 2n));
      const diffMilli = currMilli - baseMilli;
      const scaledPct =
        diffMilli >= 0n
          ? (diffMilli * 10000n * 2n + baseMilli) / (baseMilli * 2n)
          : -((-diffMilli * 10000n * 2n + baseMilli) / (baseMilli * 2n));
      const changePercent = Number(scaledPct) / 100;

      if (input.apply) {
        const hasLater =
          ((await c.query("SELECT 1 FROM rent_component WHERE tenancy_id = $1 AND kind = 'base_rent' AND lower(valid) > $2::date LIMIT 1", [id, input.effectiveDate])).rowCount ?? 0) > 0;
        if (hasLater) throw new ApiError("validation_failed", ["effectiveDate"]);
        if (newRentCents === previousRentCents) throw new ApiError("validation_failed", ["currentCpi"]);
        await this.writeRent(c, tenantId, id, "base_rent", newRentCents, input.effectiveDate);
        await c.query("UPDATE tenancy SET index_base_cpi = $2::numeric, index_base_date = $3::date WHERE id = $1", [
          id,
          input.currentCpi,
          input.effectiveDate,
        ]);
        await correctCharges(c, tenantId, id, todayInGermany());
      }

      return {
        baseCpi: t.baseCpi,
        currentCpi: input.currentCpi,
        baseDate: t.baseDate,
        effectiveDate: input.effectiveDate,
        previousRentCents,
        newRentCents,
        changePercent,
        applied: input.apply,
      };
    });
  }

  /** Lists deposit interest credits recorded on a tenancy. */
  listDepositInterest(tenantId: string, tenancyId: string): Promise<DepositInterest[]> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1", [tenancyId])).rows[0]);
      const rows = (
        await c.query<Omit<DepositInterest, "amountCents"> & { amountCents: string }>(
          `SELECT id, tenancy_id AS "tenancyId", credited_on::text AS "creditedOn", amount_cents::text AS "amountCents",
                  note, reversal_entry_id IS NOT NULL AS reversed
           FROM deposit_interest WHERE tenancy_id = $1 ORDER BY credited_on, id`,
          [tenancyId],
        )
      ).rows;
      return rows.map((r) => ({ ...r, amountCents: Number(BigInt(r.amountCents)) }));
    });
  }

  /**
   * Records deposit interest credited to the tenant (§ 551 (3) BGB, tax brief T5):
   * debits Bank (180000) and credits Tenant deposits received (355000), never income.
   */
  recordDepositInterest(
    tenantId: string,
    tenancyId: string,
    input: { creditedOn: string; amountCents: number; note?: string | null },
  ): Promise<DepositInterest> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("SELECT 1 FROM tenancy WHERE id = $1 FOR UPDATE", [tenancyId])).rows[0]);
      const accounts = (
        await c.query<{ code: string; id: string }>("SELECT code, id FROM account WHERE code = ANY($1::text[])", [
          [POSTING_ACCOUNTS.bank, POSTING_ACCOUNTS.tenantDeposit],
        ])
      ).rows;
      const bankId = accounts.find((a) => a.code === POSTING_ACCOUNTS.bank)!.id;
      const depositId = accounts.find((a) => a.code === POSTING_ACCOUNTS.tenantDeposit)!.id;
      const amount = BigInt(input.amountCents);
      const entryId = await postJournalEntry(c, tenantId, {
        bookingDate: input.creditedOn,
        description: ENTRY_DESCRIPTION.depositInterest,
        lines: [
          { accountId: bankId, amountCents: amount },
          { accountId: depositId, amountCents: -amount },
        ],
      });
      const row = (
        await c.query<Omit<DepositInterest, "amountCents"> & { amountCents: string }>(
          `INSERT INTO deposit_interest (tenant_id, tenancy_id, credited_on, amount_cents, note, journal_entry_id)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, tenancy_id AS "tenancyId", credited_on::text AS "creditedOn", amount_cents::text AS "amountCents",
                     note, reversal_entry_id IS NOT NULL AS reversed`,
          [tenantId, tenancyId, input.creditedOn, amount.toString(), input.note ?? null, entryId],
        )
      ).rows[0]!;
      return { ...row, amountCents: Number(BigInt(row.amountCents)) };
    });
  }

  /** Reverses a recorded deposit interest credit. */
  reverseDepositInterest(tenantId: string, id: string, bookingDate: string): Promise<void> {
    return this.db.run(tenantId, async (c) => {
      const row = found(
        (
          await c.query<{ entryId: string; reversed: boolean; creditedOn: string }>(
            `SELECT journal_entry_id AS "entryId", reversal_entry_id IS NOT NULL AS reversed, credited_on::text AS "creditedOn"
             FROM deposit_interest WHERE id = $1 FOR UPDATE`,
            [id],
          )
        ).rows[0],
      );
      if (row.reversed) throw new ApiError("conflict");
      if (bookingDate < row.creditedOn) throw new ApiError("validation_failed", ["bookingDate"]);
      const reversal = await reverseJournalEntry(c, tenantId, row.entryId, {
        bookingDate,
        description: ENTRY_DESCRIPTION.depositInterestReversal,
      });
      await c.query("UPDATE deposit_interest SET reversal_entry_id = $2 WHERE id = $1", [id, reversal]);
    });
  }

  /** Changes how partial months are charged; charges already created are corrected. */
  setProration(tenantId: string, id: string, proration: ProrationMethod): Promise<Tenancy> {
    return this.db.run(tenantId, async (c) => {
      found((await c.query("UPDATE tenancy SET proration = $2 WHERE id = $1 RETURNING id", [id, proration])).rows[0]);
      await correctCharges(c, tenantId, id, todayInGermany());
      return found((await this.read(c, "t.id = $2", [todayInGermany(), id]))[0]);
    });
  }

  private writeRent(c: pg.PoolClient, tenantId: string, tenancyId: string, kind: RentComponentKind, amountCents: number, validFrom: string): Promise<void> {
    return setValueFrom(c, tenantId, { table: "rent_component", key: { tenancy_id: tenancyId, kind }, valueColumn: "amount_cents" }, amountCents, validFrom);
  }

  /** `$1` is always the day whose rent is reported. */
  private async read(c: pg.PoolClient, where: string, params: unknown[]): Promise<Tenancy[]> {
    type TenancyRow = Omit<Tenancy, "rent" | "depositCents" | "depositInterestCents" | "depositExceedsLimit" | "indexBaseCpi" | "indexBaseDate"> & {
      rent: Record<string, string> | null;
      depositCents: string | null;
      depositInterestCents: string;
      initialBaseRentCents: string | null;
      unitUsage: string;
      indexBaseCpi: string | null;
      indexBaseDate: string | null;
    };
    const rows = (
      await c.query<TenancyRow>(
        `SELECT t.id, t.unit_id AS "unitId", lower(t.term)::text AS "startDate", (upper(t.term) - 1)::text AS "endDate",
                t.rent_type AS "rentType", t.proration,
                (SELECT coalesce(array_agg(p.person_id ORDER BY p.person_id), '{}') FROM tenancy_party p WHERE p.tenancy_id = t.id) AS "personIds",
                (SELECT jsonb_object_agg(r.kind, r.amount_cents::text) FROM rent_component r WHERE r.tenancy_id = t.id AND r.valid @> $1::date) AS rent,
                t.deposit_cents::text AS "depositCents", t.deposit_held AS "depositHeld",
                (SELECT o.persons FROM tenancy_occupants o WHERE o.tenancy_id = t.id AND o.valid @> $1::date) AS occupants,
                (SELECT coalesce(sum(di.amount_cents), 0)::text FROM deposit_interest di WHERE di.tenancy_id = t.id AND di.reversal_entry_id IS NULL) AS "depositInterestCents",
                (SELECT r.amount_cents::text FROM rent_component r WHERE r.tenancy_id = t.id AND r.kind = 'base_rent' ORDER BY lower(r.valid) LIMIT 1) AS "initialBaseRentCents",
                u.usage AS "unitUsage",
                trim_scale(t.index_base_cpi)::text AS "indexBaseCpi",
                t.index_base_date::text AS "indexBaseDate"
         FROM tenancy t JOIN unit u ON u.id = t.unit_id WHERE ${where} ORDER BY lower(t.term), t.id`,
        params,
      )
    ).rows;
    return rows.map((row) => {
      const depositCents = row.depositCents === null ? null : Number(BigInt(row.depositCents));
      const interest = Number(BigInt(row.depositInterestCents));
      const initialBase = row.initialBaseRentCents ? BigInt(row.initialBaseRentCents) : null;
      const exceedsLimit =
        row.unitUsage === "apartment" && depositCents !== null && initialBase !== null && initialBase > 0n && BigInt(depositCents) > initialBase * 3n;
      return {
        id: row.id,
        unitId: row.unitId,
        startDate: row.startDate,
        endDate: row.endDate,
        rentType: row.rentType,
        proration: row.proration,
        personIds: row.personIds,
        rent: Object.fromEntries(Object.entries(row.rent ?? {}).map(([kind, cents]) => [kind, Number(cents)])),
        depositCents,
        depositHeld: row.depositHeld,
        occupants: row.occupants,
        ...(interest > 0 ? { depositInterestCents: interest } : {}),
        ...(exceedsLimit ? { depositExceedsLimit: true } : {}),
        ...(row.indexBaseCpi && row.indexBaseDate ? { indexBaseCpi: row.indexBaseCpi, indexBaseDate: row.indexBaseDate } : {}),
      };
    });
  }
}
