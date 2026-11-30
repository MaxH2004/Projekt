"use server";

import { api } from "../../lib/api";
import { field, invalid, submit } from "../../lib/forms";
import { parseEuroToCents } from "../../lib/money";

export async function createProperty(form: FormData): Promise<void> {
  await submit("/properties", async () => {
    const property = await api<{ id: string }>("POST", "/properties", { name: field(form, "name") });
    return `/properties/${property.id}`;
  });
}

export async function createBuilding(form: FormData): Promise<void> {
  const propertyId = field(form, "propertyId");
  await submit(`/properties/${propertyId}`, async () => {
    await api("POST", `/properties/${propertyId}/buildings`, {
      street: field(form, "street"),
      postalCode: field(form, "postalCode"),
      city: field(form, "city"),
      state: field(form, "state") || null,
    });
  });
}

export async function createUnit(form: FormData): Promise<void> {
  const back = `/properties/${field(form, "propertyId")}`;
  const areaText = field(form, "area");
  // Area in m² with up to two decimals, read like an amount: 54,37 → 5437.
  const area = areaText ? parseEuroToCents(areaText) : null;
  if (areaText && (area === null || area === 0)) invalid(back, ["area.areaCentiSqm"]);
  await submit(back, async () => {
    await api("POST", `/buildings/${field(form, "buildingId")}/units`, {
      label: field(form, "label"),
      usage: field(form, "usage") || "apartment",
      ...(area ? { area: { areaCentiSqm: area, validFrom: field(form, "areaFrom") } } : {}),
    });
  });
}

export async function updateUnit(form: FormData): Promise<void> {
  await submit(`/properties/${field(form, "propertyId")}`, async () => {
    await api("PATCH", `/units/${field(form, "unitId")}`, { label: field(form, "label"), usage: field(form, "usage") });
  });
}

export async function createPerson(form: FormData): Promise<void> {
  const kind = field(form, "kind");
  const contact = { email: field(form, "email") || null, phone: field(form, "phone") || null };
  await submit("/persons", async () => {
    await api(
      "POST",
      "/persons",
      kind === "legal"
        ? { kind, companyName: field(form, "companyName"), ...contact }
        : { kind: "natural", givenName: field(form, "givenName") || null, familyName: field(form, "familyName"), ...contact },
    );
  });
}

function cents(form: FormData, name: string, back: string, required: boolean): number {
  const text = field(form, name);
  if (!text && !required) return 0;
  const value = parseEuroToCents(text);
  if (value === null) invalid(back, [name]);
  return value;
}

export async function createTenancy(form: FormData): Promise<void> {
  const back = "/tenancies";
  const body = {
    unitId: field(form, "unitId"),
    startDate: field(form, "startDate"),
    endDate: field(form, "endDate") || null,
    proration: field(form, "proration") || "calendar_days",
    personIds: form.getAll("personIds").map(String),
    baseRentCents: cents(form, "baseRentCents", back, true),
    operatingCostAdvanceCents: cents(form, "operatingCostAdvanceCents", back, false),
    heatingCostAdvanceCents: cents(form, "heatingCostAdvanceCents", back, false),
  };
  await submit(back, async () => {
    const tenancy = await api<{ id: string }>("POST", "/tenancies", body);
    return `/tenancies/${tenancy.id}`;
  });
}

export async function changeRent(form: FormData): Promise<void> {
  const id = field(form, "tenancyId");
  const back = `/tenancies/${id}`;
  const amountCents = cents(form, "amountCents", back, true);
  await submit(back, async () => {
    await api("PUT", `/tenancies/${id}/rent`, { kind: field(form, "kind"), amountCents, validFrom: field(form, "validFrom") });
  });
}

export async function endTenancy(form: FormData): Promise<void> {
  const id = field(form, "tenancyId");
  await submit(`/tenancies/${id}`, async () => {
    await api("POST", `/tenancies/${id}/end`, { endDate: field(form, "endDate") });
  });
}
