import Link from "next/link";
import { PRORATION_METHODS } from "@hv/contracts";
import { loadDirectory } from "../../lib/directory";
import { getTranslate } from "../../lib/locale";
import type { MessageKey } from "../../lib/messages";
import { formatCents, formatDate } from "../../lib/money";
import { param, type SearchParams } from "../../lib/page";
import { createTenancy } from "../actions/master-data";
import { ErrorBanner } from "../_components/error-banner";

export default async function TenanciesPage({ searchParams }: { searchParams: SearchParams }) {
  const { locale, t } = await getTranslate();
  const sp = await searchParams;
  const dir = await loadDirectory();
  return (
    <main>
      <h1>{t("nav.tenancies")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {dir.tenancies.length === 0 ? (
        <p className="muted">{t("tenancies.empty")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("field.unit")}</th>
              <th>{t("field.tenants")}</th>
              <th>{t("field.startDate")}</th>
              <th>{t("field.endDate")}</th>
              <th className="num">{t("rent.base_rent")}</th>
            </tr>
          </thead>
          <tbody>
            {dir.tenancies.map((tenancy) => (
              <tr key={tenancy.id}>
                <td>
                  <Link href={`/tenancies/${tenancy.id}`}>{dir.unitLabel(tenancy.unitId)}</Link>
                </td>
                <td>{tenancy.personIds.map(dir.personName).join(", ")}</td>
                <td>{formatDate(tenancy.startDate, locale)}</td>
                <td>{tenancy.endDate ? formatDate(tenancy.endDate, locale) : "–"}</td>
                <td className="num">{tenancy.rent.base_rent === undefined ? "–" : formatCents(tenancy.rent.base_rent, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>{t("tenancies.new")}</h2>
      {dir.units.length === 0 || dir.persons.length === 0 ? (
        <p className="muted">{t("tenancies.needUnitAndPerson")}</p>
      ) : (
        <form action={createTenancy} className="stack wide">
          <label>
            {t("field.unit")}
            <select name="unitId" required>
              {dir.units.map((u) => (
                <option key={u.id} value={u.id}>
                  {dir.unitLabel(u.id)}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>{t("field.tenants")}</legend>
            {dir.persons.map((p) => (
              <label key={p.id} className="check">
                <input type="checkbox" name="personIds" value={p.id} /> {dir.personName(p.id)}
              </label>
            ))}
          </fieldset>
          <div className="row">
            <label>
              {t("field.startDate")}
              <input name="startDate" type="date" required />
            </label>
            <label>
              {t("field.endDate")}
              <input name="endDate" type="date" />
            </label>
            <label>
              {t("field.proration")}
              <select name="proration" defaultValue="calendar_days">
                {PRORATION_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`proration.${m}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label>
              {t("rent.base_rent")}
              <input name="baseRentCents" inputMode="decimal" placeholder="800,00" required />
            </label>
            <label>
              {t("rent.operating_cost_advance")}
              <input name="operatingCostAdvanceCents" inputMode="decimal" placeholder="150,00" />
            </label>
            <label>
              {t("rent.heating_cost_advance")}
              <input name="heatingCostAdvanceCents" inputMode="decimal" placeholder="80,00" />
            </label>
          </div>
          <button type="submit">{t("action.create")}</button>
        </form>
      )}
    </main>
  );
}
