import { z } from "zod";

export const idSchema = z.uuid();

/** Calendar date YYYY-MM-DD (years 1900–2199) that exists (no 30 February). */
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    if (year < 1900 || year > 2199) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });

const text = (max = 200) => z.string().trim().min(1).max(max);
const optionalText = (max = 200) => z.string().trim().min(1).max(max).nullish();

/** Amount in cents as a JSON integer. */
export const centsSchema = z.number().int().min(0).max(100_000_000_000);

// --- Owners, properties, buildings, units ---

const ownerContact = { email: z.string().trim().toLowerCase().pipe(z.email().max(254)).nullish(), phone: optionalText(50) };

export const ownerInputSchema = z.object({
  name: text(),
  street: optionalText(),
  postalCode: optionalText(20),
  city: optionalText(),
  taxId: optionalText(50),
  ...ownerContact,
});

export interface Owner {
  readonly id: string;
  readonly name: string;
  readonly street: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly taxId: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export const propertyInputSchema = z.object({
  name: text(),
  ownerId: idSchema.nullish(),
});
export interface Property {
  readonly id: string;
  readonly name: string;
  readonly ownershipForm: "rental" | "weg";
  readonly ownerId?: string;
}

/** German federal states, ISO 3166-2:DE codes without the "DE-" prefix. */
export const FEDERAL_STATES = ["BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH"] as const;
export type FederalState = (typeof FEDERAL_STATES)[number];

export const buildingInputSchema = z.object({ street: text(), postalCode: text(20), city: text(), state: z.enum(FEDERAL_STATES).nullish() });
export interface Building {
  readonly id: string;
  readonly propertyId: string;
  readonly street: string;
  readonly postalCode: string;
  readonly city: string;
  /** Needed for public holidays and with them due dates in working days; null until entered. */
  readonly state: FederalState | null;
}

/** Area in hundredths of a square metre: 54.37 m2 = 5437. */
export const unitAreaInputSchema = z.object({ areaCentiSqm: z.number().int().min(1).max(100_000_000), validFrom: isoDateSchema });
/** What a unit is let as; decides the income account of its base rent. */
export const UNIT_USAGES = ["apartment", "garage", "other"] as const;
export type UnitUsage = (typeof UNIT_USAGES)[number];

const unitExtras = {
  /** Room count in tenths (e.g. 2.5 rooms = 25). */
  roomsTenths: z.number().int().min(5).max(990).nullish(),
  /** Co-ownership share numerator (e.g. 125 of 1000 MEA). */
  coOwnershipNumerator: z.number().int().min(1).max(1_000_000).nullish(),
  /** Co-ownership share denominator (e.g. 1000 MEA). */
  coOwnershipDenominator: z.number().int().min(1).max(1_000_000).nullish(),
};

const validCoOwnership = (u: { coOwnershipNumerator?: number | null; coOwnershipDenominator?: number | null }) => {
  const hasNum = u.coOwnershipNumerator !== null && u.coOwnershipNumerator !== undefined;
  const hasDen = u.coOwnershipDenominator !== null && u.coOwnershipDenominator !== undefined;
  if (hasNum !== hasDen) return false;
  if (hasNum && hasDen && u.coOwnershipNumerator! > u.coOwnershipDenominator!) return false;
  return true;
};

export const unitInputSchema = z
  .object({ label: text(), usage: z.enum(UNIT_USAGES).default("apartment"), area: unitAreaInputSchema.optional(), ...unitExtras })
  .refine(validCoOwnership, { path: ["coOwnershipNumerator"] });
/** A new usage applies to postings made from then on. */
export const unitPatchSchema = z
  .object({ label: text(), usage: z.enum(UNIT_USAGES).optional(), ...unitExtras })
  .refine(validCoOwnership, { path: ["coOwnershipNumerator"] });
export interface Unit {
  readonly id: string;
  readonly buildingId: string;
  readonly label: string;
  readonly usage: UnitUsage;
  /** Area valid today, or null if none is recorded for today. */
  readonly areaCentiSqm: number | null;
  readonly roomsTenths?: number;
  readonly coOwnershipNumerator?: number;
  readonly coOwnershipDenominator?: number;
}
export interface UnitAreaVersion {
  readonly areaCentiSqm: number;
  readonly validFrom: string;
  /** Last day this area applies; null = still valid. */
  readonly validTo: string | null;
}

// --- Persons and tenancies ---

const contact = { email: z.string().trim().toLowerCase().pipe(z.email().max(254)).nullish(), phone: optionalText(50) };
export const personInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("natural"), givenName: optionalText(), familyName: text(), ...contact }),
  z.object({ kind: z.literal("legal"), companyName: text(), ...contact }),
]);
export interface Person {
  readonly id: string;
  readonly kind: "natural" | "legal";
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly companyName: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export const RENT_COMPONENT_KINDS = ["base_rent", "operating_cost_advance", "heating_cost_advance"] as const;
export type RentComponentKind = (typeof RENT_COMPONENT_KINDS)[number];
/** What a charge can be for: a rent component, or the balance of an operating cost settlement. */
export const CHARGE_KINDS = [...RENT_COMPONENT_KINDS, "settlement_balance"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
export const RENT_TYPES = ["fixed", "graduated", "indexed"] as const;
/** How a month the tenancy covers only partly is charged: by calendar days, or 1/30 per day. The contract decides. */
export const PRORATION_METHODS = ["calendar_days", "thirty_days"] as const;
export type ProrationMethod = (typeof PRORATION_METHODS)[number];
export const prorationChangeSchema = z.object({ proration: z.enum(PRORATION_METHODS) });

export const tenancyInputSchema = z
  .object({
    unitId: idSchema,
    startDate: isoDateSchema,
    /** Last day of the tenancy; omit for an open-ended one. */
    endDate: isoDateSchema.nullish(),
    rentType: z.enum(RENT_TYPES).default("fixed"),
    proration: z.enum(PRORATION_METHODS).default("calendar_days"),
    personIds: z.array(idSchema).min(1).max(20),
    baseRentCents: centsSchema,
    operatingCostAdvanceCents: centsSchema.default(0),
    heatingCostAdvanceCents: centsSchema.default(0),
  })
  .refine((t) => !t.endDate || t.endDate >= t.startDate, { path: ["endDate"] })
  .refine((t) => new Set(t.personIds).size === t.personIds.length, { path: ["personIds"] });

export const RENT_CHANGE_MODES = ["correction", "increase"] as const;
export type RentChangeMode = (typeof RENT_CHANGE_MODES)[number];
export const RENT_INCREASE_BASES = ["agreement", "comparison_rent", "modernisation", "graduated", "indexed"] as const;
export type RentIncreaseBasis = (typeof RENT_INCREASE_BASES)[number];

export const tenancyEndSchema = z.object({ endDate: isoDateSchema });
export const rentChangeSchema = z.object({
  kind: z.enum(RENT_COMPONENT_KINDS),
  amountCents: centsSchema,
  validFrom: isoDateSchema,
  /** "increase" refuses retroactive effective dates (L4 proposal); "correction" allows fixing past data. */
  mode: z.enum(RENT_CHANGE_MODES).default("correction"),
  legalBasis: z.enum(RENT_INCREASE_BASES).optional(),
});

/** Graduated rent steps (§ 557a BGB): at least 12 months between steps. */
export const graduatedStepsSchema = z.object({
  steps: z
    .array(z.object({ validFrom: isoDateSchema, amountCents: centsSchema.min(1) }))
    .min(1)
    .max(50),
});

/** Consumer price index (VPI) string with up to 3 decimals, strictly positive. */
const cpiSchema = z
  .string()
  .regex(/^\d{1,4}(\.\d{1,3})?$/)
  .refine((v) => Number(v) > 0);

export const indexBaseSchema = z.object({
  baseCpi: cpiSchema,
  baseDate: isoDateSchema,
});

export const indexAdjustmentSchema = z.object({
  currentCpi: cpiSchema,
  effectiveDate: isoDateSchema,
  apply: z.boolean().default(false),
});

export interface IndexAdjustmentResult {
  readonly baseCpi: string;
  readonly currentCpi: string;
  readonly baseDate: string;
  readonly effectiveDate: string;
  readonly previousRentCents: number;
  readonly newRentCents: number;
  /** Percentage change rounded to two decimals. */
  readonly changePercent: number;
  readonly applied: boolean;
}

export const depositInterestSchema = z.object({
  creditedOn: isoDateSchema,
  amountCents: centsSchema.min(1),
  note: optionalText(200),
});

export interface DepositInterest {
  readonly id: string;
  readonly tenancyId: string;
  readonly creditedOn: string;
  readonly amountCents: number;
  readonly note: string | null;
  readonly reversed: boolean;
}

export interface Tenancy {
  readonly id: string;
  readonly unitId: string;
  readonly startDate: string;
  /** Last day of the tenancy; null = ongoing. */
  readonly endDate: string | null;
  readonly rentType: (typeof RENT_TYPES)[number];
  readonly proration: ProrationMethod;
  readonly personIds: readonly string[];
  /** Monthly amounts valid on the requested day; a component without an amount is missing. */
  readonly rent: Partial<Record<RentComponentKind, number>>;
  /** Agreed deposit; null if none is recorded. */
  readonly depositCents: number | null;
  /** Where the deposit is held, e.g. a savings account. */
  readonly depositHeld: string | null;
  /** People living in the unit on the requested day; null if not recorded. */
  readonly occupants: number | null;
  /** Sum of non-reversed deposit interest credited to this tenancy (355000). Omitted when 0. */
  readonly depositInterestCents?: number;
  /** True if agreed deposit exceeds 3× initial base rent (§ 551 (1) BGB warning). Omitted when false. */
  readonly depositExceedsLimit?: boolean;
  /** Consumer price index baseline for indexed rent (§ 557b BGB). Omitted when not set. */
  readonly indexBaseCpi?: string;
  readonly indexBaseDate?: string;
}

export const tenancyDepositSchema = z.object({ depositCents: centsSchema.nullable(), depositHeld: optionalText(200) });
export const tenancyOccupantsSchema = z.object({ persons: z.number().int().min(0).max(99), validFrom: isoDateSchema });

// --- Meters ---

export const METER_KINDS = ["electricity", "gas", "water_cold", "water_hot", "heat", "other"] as const;
export const METER_MEASURES = ["kWh", "MWh", "m3", "units"] as const;

export const meterInputSchema = z
  .object({
    unitId: idSchema.nullish(),
    buildingId: idSchema.nullish(),
    kind: z.enum(METER_KINDS),
    measure: z.enum(METER_MEASURES),
    serialNumber: text(100),
  })
  .refine((m) => Boolean(m.unitId) !== Boolean(m.buildingId), { path: ["unitId"] });
export interface Meter {
  readonly id: string;
  readonly unitId: string | null;
  readonly buildingId: string | null;
  readonly kind: (typeof METER_KINDS)[number];
  readonly measure: (typeof METER_MEASURES)[number];
  readonly serialNumber: string;
  readonly replacedMeterId?: string;
  readonly replacedOn?: string;
}

/** Reading as a decimal string with up to three decimals, e.g. "1234.5". Never a float. */
export const meterReadingInputSchema = z.object({
  readingDate: isoDateSchema,
  value: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/),
});

export const meterReplaceSchema = z.object({
  serialNumber: text(100),
  replacedOn: isoDateSchema,
  finalReading: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/),
  initialReading: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/).default("0"),
});
export interface MeterReading {
  readonly id: string;
  readonly readingDate: string;
  readonly value: string;
}
