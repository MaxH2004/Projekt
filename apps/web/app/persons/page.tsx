import type { Person } from "@hv/contracts";
import { apiGet } from "../../lib/api";
import { personName } from "../../lib/directory";
import { getTranslate } from "../../lib/locale";
import { param, type SearchParams } from "../../lib/page";
import { createPerson } from "../actions/master-data";
import { ErrorBanner } from "../_components/error-banner";

export default async function PersonsPage({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await getTranslate();
  const sp = await searchParams;
  const persons = await apiGet<Person[]>("/persons");
  return (
    <main>
      <h1>{t("nav.persons")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {persons.length === 0 ? (
        <p className="muted">{t("persons.empty")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("field.name")}</th>
              <th>{t("field.email")}</th>
              <th>{t("field.phone")}</th>
            </tr>
          </thead>
          <tbody>
            {persons.map((p) => (
              <tr key={p.id}>
                <td>{personName(p)}</td>
                <td>{p.email ?? ""}</td>
                <td>{p.phone ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>{t("persons.new")}</h2>
      <form action={createPerson} className="row">
        <label>
          {t("field.kind")}
          <select name="kind" defaultValue="natural">
            <option value="natural">{t("persons.natural")}</option>
            <option value="legal">{t("persons.legal")}</option>
          </select>
        </label>
        <label>
          {t("field.givenName")}
          <input name="givenName" />
        </label>
        <label>
          {t("field.familyName")}
          <input name="familyName" />
        </label>
        <label>
          {t("field.companyName")}
          <input name="companyName" />
        </label>
        <label>
          {t("field.email")}
          <input name="email" type="email" />
        </label>
        <label>
          {t("field.phone")}
          <input name="phone" />
        </label>
        <button type="submit">{t("action.create")}</button>
      </form>
    </main>
  );
}
