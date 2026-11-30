import { FEDERAL_STATES, UNIT_USAGES, type Building, type Property, type Unit } from "@hv/contracts";
import { notFound } from "next/navigation";
import { ApiFailure, apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import type { MessageKey } from "../../../lib/messages";
import { formatHundredths } from "../../../lib/money";
import { param, type SearchParams } from "../../../lib/page";
import { createBuilding, createUnit, updateUnit } from "../../actions/master-data";
import { ErrorBanner } from "../../_components/error-banner";

export default async function PropertyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { locale, t } = await getTranslate();
  const { id } = await params;
  const sp = await searchParams;
  const property = (await apiGet<Property[]>("/properties")).find((p) => p.id === id);
  if (!property) notFound();
  const buildings = await apiGet<Building[]>(`/properties/${id}/buildings`).catch((err) => {
    if (err instanceof ApiFailure && err.status === 404) notFound();
    throw err;
  });
  const units = await Promise.all(buildings.map((b) => apiGet<Unit[]>(`/buildings/${b.id}/units`)));
  const area = (centi: number | null) => (centi === null ? "–" : `${formatHundredths(centi, locale)} m²`);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <main>
      <h1>{property.name}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {buildings.map((building, i) => (
        <section key={building.id} className="card">
          <h2>
            {building.street}, {building.postalCode} {building.city}
            {building.state ? ` (${t(`state.${building.state}` as MessageKey)})` : ""}
          </h2>
          <table>
            <thead>
              <tr>
                <th>{t("field.label")}</th>
                <th>{t("field.usage")}</th>
                <th>{t("field.area")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {units[i]!.map((unit) => (
                <tr key={unit.id}>
                  <td colSpan={2}>
                    <form action={updateUnit} className="row inline">
                      <input type="hidden" name="propertyId" value={id} />
                      <input type="hidden" name="unitId" value={unit.id} />
                      <input name="label" defaultValue={unit.label} aria-label={t("field.label")} required />
                      <select name="usage" defaultValue={unit.usage} aria-label={t("field.usage")}>
                        {UNIT_USAGES.map((u) => (
                          <option key={u} value={u}>
                            {t(`usage.${u}` as MessageKey)}
                          </option>
                        ))}
                      </select>
                      <button type="submit">{t("action.save")}</button>
                    </form>
                  </td>
                  <td>{area(unit.areaCentiSqm)}</td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          <h3>{t("units.new")}</h3>
          <form action={createUnit} className="row">
            <input type="hidden" name="propertyId" value={id} />
            <input type="hidden" name="buildingId" value={building.id} />
            <label>
              {t("field.label")}
              <input name="label" required />
            </label>
            <label>
              {t("field.usage")}
              <select name="usage" defaultValue="apartment">
                {UNIT_USAGES.map((u) => (
                  <option key={u} value={u}>
                    {t(`usage.${u}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("field.areaSqm")}
              <input name="area" inputMode="decimal" placeholder="54,37" />
            </label>
            <label>
              {t("field.validFrom")}
              <input name="areaFrom" type="date" defaultValue={today} />
            </label>
            <button type="submit">{t("action.create")}</button>
          </form>
        </section>
      ))}
      <h2>{t("buildings.new")}</h2>
      <form action={createBuilding} className="row">
        <input type="hidden" name="propertyId" value={id} />
        <label>
          {t("field.street")}
          <input name="street" required />
        </label>
        <label>
          {t("field.postalCode")}
          <input name="postalCode" required />
        </label>
        <label>
          {t("field.city")}
          <input name="city" required />
        </label>
        <label>
          {t("field.state")}
          <select name="state" defaultValue="" required>
            <option value="" disabled>
              {t("field.stateChoose")}
            </option>
            {FEDERAL_STATES.map((s) => (
              <option key={s} value={s}>
                {t(`state.${s}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">{t("action.create")}</button>
      </form>
    </main>
  );
}
