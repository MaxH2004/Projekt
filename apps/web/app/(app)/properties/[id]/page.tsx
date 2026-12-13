import { FEDERAL_STATES, FORMAT_LOCALE, METER_KINDS, METER_MEASURES, UNIT_USAGES, type Building, type DocumentInfo, type Meter, type Property, type Unit, type UnitAreaVersion } from "@hv/contracts";
import { Documents } from "../../../../components/documents";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Field } from "../../../../components/field";
import { ActionButton, Form } from "../../../../components/form";
import { ApiFailure, apiGet } from "../../../../lib/api";
import { getTranslate } from "../../../../lib/locale";
import { formatArea, formatDate } from "../../../../lib/money";
import { createBuilding, createMeter, createUnit, deleteMeter, renameProperty, renameUnit, setUnitArea, updateBuilding } from "../../../actions/master-data";

export default async function PropertyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { locale, t } = await getTranslate();
  let property: Property | undefined;
  try {
    property = (await apiGet<Property[]>("/properties")).find((p) => p.id === id);
  } catch (err) {
    if (!(err instanceof ApiFailure && err.code === "not_found")) throw err;
  }
  if (!property) notFound();
  const buildings = await apiGet<Building[]>(`/properties/${id}/buildings`);
  const [units, documents, meters] = await Promise.all([
    Promise.all(buildings.map((b) => apiGet<Unit[]>(`/buildings/${b.id}/units`))),
    apiGet<DocumentInfo[]>(`/documents?propertyId=${id}`),
    apiGet<Meter[]>("/meters"),
  ]);
  const areas = new Map(
    await Promise.all(units.flat().map(async (u) => [u.id, await apiGet<UnitAreaVersion[]>(`/units/${u.id}/areas`)] as const)),
  );
  const meterList = (list: Meter[]) =>
    list.length === 0 ? null : (
      <ul className="document-list">
        {list.map((m) => (
          <li key={m.id}>
            <Link href={`/meters/${m.id}`}>
              {t(`meter.kind.${m.kind}`)} · {m.serialNumber}
            </Link>
            <span className="muted small">{t(`meter.measure.${m.measure}`)}</span>
            <ActionButton action={deleteMeter.bind(null, m.id, id)} label={t("action.delete")} className="link-button" confirm={t("meters.deleteConfirm")} />
          </li>
        ))}
      </ul>
    );

  return (
    <>
      <p className="breadcrumb">
        <Link href="/properties">{t("properties.title")}</Link>
      </p>
      <h1>{property.name}</h1>
      {buildings.map((b, i) => (
        <section className="card" key={b.id}>
          <h2>
            {b.street}, {b.postalCode} {b.city}
            {b.state ? ` · ${t(`state.${b.state}`)}` : ""}
          </h2>
          {b.state ? null : <p className="muted small">{t("buildings.stateMissing")}</p>}
          {units[i]!.length === 0 ? (
            <p className="muted">{t("units.empty")}</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{t("field.unitLabel")}</th>
                  <th className="num">{t("field.area")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {units[i]!.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.label} <span className="muted small">{t(`usage.${u.usage}`)}</span>
                      {u.roomsTenths !== undefined ? (
                        <span className="muted small">
                          {" "}
                          · {new Intl.NumberFormat(FORMAT_LOCALE[locale], { maximumFractionDigits: 1 }).format(u.roomsTenths / 10)} {t("units.roomsShort")}
                        </span>
                      ) : null}
                      {u.coOwnershipNumerator !== undefined && u.coOwnershipDenominator !== undefined ? (
                        <span className="muted small"> · {u.coOwnershipNumerator}/{u.coOwnershipDenominator} {t("units.meaShort")}</span>
                      ) : null}
                      {meterList(meters.filter((m) => m.unitId === u.id))}
                    </td>
                    <td className="num">{u.areaCentiSqm === null ? "–" : formatArea(u.areaCentiSqm, locale)}</td>
                    <td className="actions">
                      <details>
                        <summary>{t("units.edit")}</summary>
                        <div className="unit-edit">
                          <h3>{t("units.areaHistory")}</h3>
                          {(areas.get(u.id) ?? []).length === 0 ? (
                            <p className="muted">{t("units.noArea")}</p>
                          ) : (
                            <ul className="document-list">
                              {(areas.get(u.id) ?? []).map((a) => (
                                <li key={a.validFrom}>
                                  {formatArea(a.areaCentiSqm, locale)}
                                  <span className="muted small">
                                    {formatDate(a.validFrom, locale)} – {a.validTo ? formatDate(a.validTo, locale) : t("units.today")}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                          <Form action={setUnitArea.bind(null, u.id, id)} submit={t("action.save")} className="form compact">
                            <Field label={t("field.areaSqm")}>
                              <input name="area" inputMode="decimal" required data-field="areaCentiSqm" />
                            </Field>
                            <Field label={t("field.areaValidFrom")} hint={t("units.areaChangeHint")}>
                              <input name="validFrom" type="date" required />
                            </Field>
                          </Form>
                          <Form action={renameUnit.bind(null, u.id, id)} submit={t("units.rename")} className="form compact" resetOnSuccess={false}>
                            <Field label={t("field.unitLabel")}>
                              <input name="label" required maxLength={200} defaultValue={u.label} />
                            </Field>
                            <Field label={t("field.usage")} hint={t("units.usageChangeHint")}>
                              <select name="usage" defaultValue={u.usage}>
                                {UNIT_USAGES.map((usage) => (
                                  <option key={usage} value={usage}>
                                    {t(`usage.${usage}`)}
                                  </option>
                                ))}
                              </select>
                            </Field>
                            <Field label={t("field.rooms")}>
                              <input
                                name="roomsTenths"
                                inputMode="decimal"
                                defaultValue={u.roomsTenths !== undefined ? new Intl.NumberFormat(FORMAT_LOCALE[locale], { maximumFractionDigits: 1, useGrouping: false }).format(u.roomsTenths / 10) : ""}
                                placeholder={new Intl.NumberFormat(FORMAT_LOCALE[locale], { maximumFractionDigits: 1, useGrouping: false }).format(2.5)}
                              />
                            </Field>
                            <Field label={t("field.coOwnershipNumerator")}>
                              <input name="coOwnershipNumerator" type="number" min={1} defaultValue={u.coOwnershipNumerator ?? undefined} className="narrow-input" />
                            </Field>
                            <Field label={t("field.coOwnershipDenominator")}>
                              <input name="coOwnershipDenominator" type="number" min={1} defaultValue={u.coOwnershipDenominator ?? undefined} className="narrow-input" />
                            </Field>
                          </Form>
                        </div>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {meters.some((m) => m.buildingId === b.id) ? (
            <>
              <h3>{t("meters.building")}</h3>
              {meterList(meters.filter((m) => m.buildingId === b.id))}
            </>
          ) : null}
          <details>
            <summary>{t("buildings.edit")}</summary>
            <Form action={updateBuilding.bind(null, b.id, id)} submit={t("action.save")} className="form inline" resetOnSuccess={false}>
              <Field label={t("field.street")}>
                <input name="street" required maxLength={200} defaultValue={b.street} />
              </Field>
              <Field label={t("field.postalCode")}>
                <input name="postalCode" required maxLength={20} defaultValue={b.postalCode} />
              </Field>
              <Field label={t("field.city")}>
                <input name="city" required maxLength={200} defaultValue={b.city} />
              </Field>
              <Field label={t("field.state")} hint={t("buildings.stateHint")}>
                <select name="state" defaultValue={b.state ?? ""} required>
                  <option value="" disabled>
                    {t("field.stateChoose")}
                  </option>
                  {FEDERAL_STATES.map((s) => (
                    <option key={s} value={s}>
                      {t(`state.${s}`)}
                    </option>
                  ))}
                </select>
              </Field>
            </Form>
          </details>
          <details>
            <summary>{t("units.new")}</summary>
            <Form action={createUnit.bind(null, id, b.id)} submit={t("action.create")} className="form inline">
              <Field label={t("field.unitLabel")} hint={t("units.labelHint")}>
                <input name="label" required maxLength={200} />
              </Field>
              <Field label={t("field.usage")}>
                <select name="usage" defaultValue="apartment">
                  {UNIT_USAGES.map((usage) => (
                    <option key={usage} value={usage}>
                      {t(`usage.${usage}`)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("field.areaSqm")}>
                <input name="area" inputMode="decimal" data-field="area.areaCentiSqm" />
              </Field>
              <Field label={t("field.areaValidFrom")} hint={t("units.areaValidFromHint")}>
                <input name="areaValidFrom" type="date" data-field="area.validFrom" />
              </Field>
            </Form>
          </details>
        </section>
      ))}
      <section className="card">
        <h2>{t("buildings.new")}</h2>
        {buildings.length === 0 ? <p className="muted">{t("buildings.empty")}</p> : null}
        <Form action={createBuilding.bind(null, id)} submit={t("action.create")} className="form inline">
          <Field label={t("field.street")}>
            <input name="street" required maxLength={200} />
          </Field>
          <Field label={t("field.postalCode")}>
            <input name="postalCode" required maxLength={20} />
          </Field>
          <Field label={t("field.city")}>
            <input name="city" required maxLength={200} />
          </Field>
          <Field label={t("field.state")} hint={t("buildings.stateHint")}>
            <select name="state" defaultValue="" required>
              <option value="" disabled>
                {t("field.stateChoose")}
              </option>
              {FEDERAL_STATES.map((s) => (
                <option key={s} value={s}>
                  {t(`state.${s}`)}
                </option>
              ))}
            </select>
          </Field>
        </Form>
      </section>
      {buildings.length > 0 ? (
        <section className="card">
          <h2>{t("meters.new")}</h2>
          <Form action={createMeter.bind(null, id)} submit={t("action.create")} className="form inline">
            <Field label={t("meters.target")}>
              <select name="target" required>
                {buildings.map((b, i) => (
                  <optgroup key={b.id} label={b.street}>
                    <option value={`building:${b.id}`}>{t("meters.wholeBuilding")}</option>
                    {units[i]!.map((u) => (
                      <option key={u.id} value={`unit:${u.id}`}>
                        {u.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label={t("meters.kind")}>
              <select name="kind">
                {METER_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`meter.kind.${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("meters.measure")}>
              <select name="measure">
                {METER_MEASURES.map((m) => (
                  <option key={m} value={m}>
                    {t(`meter.measure.${m}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("meters.serialNumber")}>
              <input name="serialNumber" required maxLength={100} />
            </Field>
          </Form>
        </section>
      ) : null}
      <section className="card">
        <h2>{t("documents.title")}</h2>
        <Documents documents={documents} target={{ propertyId: id, path: `/properties/${id}` }} kinds={["contract", "correspondence", "other"]} locale={locale} t={t} />
      </section>
      <details className="card">
        <summary>{t("properties.rename")}</summary>
        <Form action={renameProperty.bind(null, id)} submit={t("action.save")}>
          <Field label={t("field.name")}>
            <input name="name" required maxLength={200} defaultValue={property.name} />
          </Field>
        </Form>
      </details>
    </>
  );
}
