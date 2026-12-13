"use server";

import type { Building, Person, Property, Tenancy, Unit } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { api } from "../../lib/api";
import { assertId, fields, formAction, InvalidInput, type FormState } from "../../lib/form";

export async function createProperty(previous: FormState, data: FormData): Promise<FormState> {
  let created: Property | undefined;
  const state = await formAction(previous, async () => {
    created = await api<Property>("POST", "/properties", { name: fields(data).text("name") });
  });
  if (!created) return state;
  redirect(`/properties/${created.id}`);
}

export async function renameProperty(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    await api("PATCH", `/properties/${safeId}`, { name: fields(data).text("name") });
    revalidatePath(`/properties/${safeId}`);
  });
}

export async function createBuilding(propertyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safePropertyId = assertId(propertyId, "propertyId");
    const f = fields(data);
    await api<Building>("POST", `/properties/${safePropertyId}/buildings`, {
      street: f.text("street"),
      postalCode: f.text("postalCode"),
      city: f.text("city"),
      state: f.optionalText("state"),
    });
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

function parseRoomsTenths(raw: string | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,2}(\.\d)?$/.test(cleaned)) throw new InvalidInput(["roomsTenths"]);
  const tenths = Math.round(Number(cleaned) * 10);
  if (tenths < 5 || tenths > 990) throw new InvalidInput(["roomsTenths"]);
  return tenths;
}

function parseOptionalInt(raw: string | null, field: string): number | null {
  if (!raw) return null;
  if (!/^\d+$/.test(raw.trim())) throw new InvalidInput([field]);
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1) throw new InvalidInput([field]);
  return n;
}

export async function createUnit(propertyId: string, buildingId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safePropertyId = assertId(propertyId, "propertyId");
    const safeBuildingId = assertId(buildingId, "buildingId");
    const f = fields(data);
    const label = f.text("label");
    const area = f.optionalText("area");
    const usage = f.optionalText("usage") || "apartment";
    const roomsTenths = parseRoomsTenths(f.optionalText("roomsTenths"));
    const coOwnershipNumerator = parseOptionalInt(f.optionalText("coOwnershipNumerator"), "coOwnershipNumerator");
    const coOwnershipDenominator = parseOptionalInt(f.optionalText("coOwnershipDenominator"), "coOwnershipDenominator");
    const body: Record<string, unknown> = { label, usage, roomsTenths, coOwnershipNumerator, coOwnershipDenominator };
    if (area) {
      // Two decimals, read like an amount: "54,37" → 5437.
      const centiSqm = f.money("area");
      // Required with an area: a default of today would leave earlier settlement periods without one.
      body.area = { areaCentiSqm: centiSqm, validFrom: f.text("areaValidFrom") };
    }
    await api<Unit>("POST", `/buildings/${safeBuildingId}/units`, body);
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

export async function createPerson(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const kind = f.text("kind");
    const contact = { email: f.optionalText("email"), phone: f.optionalText("phone") };
    const body =
      kind === "legal"
        ? { kind, companyName: f.text("companyName"), ...contact }
        : { kind: "natural", givenName: f.optionalText("givenName"), familyName: f.text("familyName"), ...contact };
    await api<Person>("POST", "/persons", body);
    revalidatePath("/persons");
  });
}

export async function deletePerson(id: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    await api("DELETE", `/persons/${assertId(id)}`);
    revalidatePath("/persons");
  });
}

export async function createTenancy(previous: FormState, data: FormData): Promise<FormState> {
  let created: Tenancy | undefined;
  const state = await formAction(previous, async () => {
    const f = fields(data);
    const personIds = f.all("personIds");
    if (personIds.length === 0) throw new InvalidInput(["personIds"]);
    created = await api<Tenancy>("POST", "/tenancies", {
      unitId: f.text("unitId"),
      startDate: f.text("startDate"),
      endDate: f.optionalText("endDate"),
      rentType: f.text("rentType"),
      proration: f.optionalText("proration") || "calendar_days",
      personIds,
      baseRentCents: f.money("baseRentCents"),
      operatingCostAdvanceCents: f.optionalMoney("operatingCostAdvanceCents"),
      heatingCostAdvanceCents: f.optionalMoney("heatingCostAdvanceCents"),
    });
  });
  if (!created) return state;
  redirect(`/tenancies/${created.id}`);
}

export async function endTenancy(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    await api("POST", `/tenancies/${safeId}/end`, { endDate: fields(data).text("endDate") });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function changeRent(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const f = fields(data);
    const mode = f.optionalText("mode") ?? "correction";
    await api("PUT", `/tenancies/${safeId}/rent`, {
      kind: f.text("kind"),
      amountCents: f.money("amountCents"),
      validFrom: f.text("validFrom"),
      mode,
    });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function recordDepositInterest(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    await api("POST", `/tenancies/${safeId}/deposit-interest`, {
      creditedOn: f.text("creditedOn"),
      amountCents: f.money("amountCents"),
      note: f.optionalText("note"),
    });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function reverseDepositInterest(id: string, tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    await api("POST", `/deposit-interest/${safeId}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath(`/tenancies/${safeTenancyId}`);
  });
}

export async function setIndexBase(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    const baseCpi = f.text("baseCpi").replace(/\s/g, "").replace(",", ".");
    await api("PUT", `/tenancies/${safeId}/index-base`, { baseCpi, baseDate: f.text("baseDate") });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function applyIndexedRent(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    const currentCpi = f.text("currentCpi").replace(/\s/g, "").replace(",", ".");
    await api("POST", `/tenancies/${safeId}/index-adjustment`, { currentCpi, effectiveDate: f.text("effectiveDate"), apply: true });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function setUnitArea(unitId: string, propertyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeUnitId = assertId(unitId, "unitId");
    const safePropertyId = assertId(propertyId, "propertyId");
    const f = fields(data);
    await api("PUT", `/units/${safeUnitId}/area`, { areaCentiSqm: f.money("area"), validFrom: f.text("validFrom") });
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

export async function renameUnit(unitId: string, propertyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeUnitId = assertId(unitId, "unitId");
    const safePropertyId = assertId(propertyId, "propertyId");
    const f = fields(data);
    const roomsTenths = parseRoomsTenths(f.optionalText("roomsTenths"));
    const coOwnershipNumerator = parseOptionalInt(f.optionalText("coOwnershipNumerator"), "coOwnershipNumerator");
    const coOwnershipDenominator = parseOptionalInt(f.optionalText("coOwnershipDenominator"), "coOwnershipDenominator");
    await api("PATCH", `/units/${safeUnitId}`, {
      label: f.text("label"),
      usage: f.optionalText("usage") || undefined,
      roomsTenths,
      coOwnershipNumerator,
      coOwnershipDenominator,
    });
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

export async function updateBuilding(buildingId: string, propertyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeBuildingId = assertId(buildingId, "buildingId");
    const safePropertyId = assertId(propertyId, "propertyId");
    const f = fields(data);
    await api("PATCH", `/buildings/${safeBuildingId}`, {
      street: f.text("street"),
      postalCode: f.text("postalCode"),
      city: f.text("city"),
      state: f.optionalText("state"),
    });
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

/** A meter of a unit (`unit:<id>`) or of a whole building (`building:<id>`). */
export async function createMeter(propertyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safePropertyId = assertId(propertyId, "propertyId");
    const f = fields(data);
    const [scope, id] = f.text("target").split(":");
    await api("POST", "/meters", {
      ...(scope === "unit" ? { unitId: id } : { buildingId: id }),
      kind: f.text("kind"),
      measure: f.text("measure"),
      serialNumber: f.text("serialNumber"),
    });
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

export async function deleteMeter(meterId: string, propertyId: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeMeterId = assertId(meterId, "meterId");
    const safePropertyId = assertId(propertyId, "propertyId");
    await api("DELETE", `/meters/${safeMeterId}`);
    revalidatePath(`/properties/${safePropertyId}`);
  });
}

/** Readings are typed with a comma or a dot; the API takes a dot and up to three decimals. */
export async function addReading(meterId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeMeterId = assertId(meterId, "meterId");
    const f = fields(data);
    const value = f.text("value").replace(/\s/g, "").replace(",", ".");
    if (!/^\d{1,11}(\.\d{1,3})?$/.test(value)) throw new InvalidInput(["value"]);
    await api("POST", `/meters/${safeMeterId}/readings`, { readingDate: f.text("readingDate"), value });
    revalidatePath(`/meters/${safeMeterId}`);
  });
}

export async function deleteReading(readingId: string, meterId: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeReadingId = assertId(readingId, "readingId");
    const safeMeterId = assertId(meterId, "meterId");
    await api("DELETE", `/meter-readings/${safeReadingId}`);
    revalidatePath(`/meters/${safeMeterId}`);
  });
}

export async function replaceMeter(meterId: string, previous: FormState, data: FormData): Promise<FormState> {
  let replacementId: string | undefined;
  const state = await formAction(previous, async () => {
    const safeMeterId = assertId(meterId, "meterId");
    const f = fields(data);
    const finalReading = f.text("finalReading").replace(/\s/g, "").replace(",", ".");
    const initialReading = (f.optionalText("initialReading") ?? "0").replace(/\s/g, "").replace(",", ".");
    const created = await api<{ id: string }>("POST", `/meters/${safeMeterId}/replace`, {
      serialNumber: f.text("serialNumber"),
      replacedOn: f.text("replacedOn"),
      finalReading,
      initialReading,
    });
    replacementId = created.id;
  });
  if (!replacementId) return state;
  redirect(`/meters/${replacementId}`);
}

export async function updatePerson(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const f = fields(data);
    const kind = f.text("kind");
    const contact = { email: f.optionalText("email"), phone: f.optionalText("phone") };
    const body =
      kind === "legal"
        ? { kind, companyName: f.text("companyName"), ...contact }
        : { kind: "natural", givenName: f.optionalText("givenName"), familyName: f.text("familyName"), ...contact };
    await api("PUT", `/persons/${safeId}`, body);
    revalidatePath("/persons");
  });
}

/** Changes how partial months are charged; the API corrects charges already created. */
export async function setProration(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    await api("PUT", `/tenancies/${safeId}/proration`, { proration: fields(data).text("proration") });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function setDeposit(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    const amount = f.optionalText("depositCents");
    await api("PUT", `/tenancies/${safeId}/deposit`, { depositCents: amount ? f.money("depositCents") : null, depositHeld: f.optionalText("depositHeld") });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function setOccupants(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    const persons = Number(f.text("persons"));
    if (!Number.isInteger(persons) || persons < 0 || persons > 99) throw new InvalidInput(["persons"]);
    await api("PUT", `/tenancies/${safeId}/occupants`, { persons, validFrom: f.text("validFrom") });
    revalidatePath(`/tenancies/${safeId}`);
  });
}

export async function deleteTenancy(tenancyId: string, previous: FormState): Promise<FormState> {
  const state = await formAction(previous, async () => {
    await api("DELETE", `/tenancies/${assertId(tenancyId, "tenancyId")}`);
  });
  if (state.error) return state;
  redirect("/tenancies");
}
