import type { Person, Property, Tenancy, UnitWithProperty } from "@hv/contracts";
import { apiGet } from "./api";

/** Names of units, persons and tenancies for lists and pickers. Small organizations only (stage 1: up to 20 units). */
export interface Directory {
  readonly properties: Property[];
  readonly units: UnitWithProperty[];
  readonly persons: Person[];
  readonly tenancies: Tenancy[];
  unitLabel(unitId: string): string;
  personName(personId: string): string;
  tenancyLabel(tenancy: Tenancy): string;
}

export function personName(p: Person): string {
  return p.kind === "legal" ? (p.companyName ?? "") : [p.givenName, p.familyName].filter(Boolean).join(" ");
}

export async function loadDirectory(): Promise<Directory> {
  const today = new Date().toISOString().slice(0, 10);
  const [properties, units, persons, tenancies] = await Promise.all([
    apiGet<Property[]>("/properties"),
    apiGet<UnitWithProperty[]>("/units"),
    apiGet<Person[]>("/persons"),
    apiGet<Tenancy[]>(`/tenancies?on=${today}`),
  ]);
  const unitById = new Map(units.map((u) => [u.id, u]));
  const propertyById = new Map(properties.map((p) => [p.id, p]));
  const personById = new Map(persons.map((p) => [p.id, p]));
  const unitLabel = (unitId: string) => {
    const unit = unitById.get(unitId);
    if (!unit) return unitId;
    const property = propertyById.get(unit.propertyId);
    return property ? `${property.name} · ${unit.label}` : unit.label;
  };
  const name = (personId: string) => {
    const person = personById.get(personId);
    return person ? personName(person) : personId;
  };
  return {
    properties,
    units,
    persons,
    tenancies,
    unitLabel,
    personName: name,
    tenancyLabel: (t) => `${unitLabel(t.unitId)} – ${t.personIds.map(name).join(", ")}`,
  };
}
