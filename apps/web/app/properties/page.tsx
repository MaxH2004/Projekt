import Link from "next/link";
import type { Property } from "@hv/contracts";
import { apiGet } from "../../lib/api";
import { getTranslate } from "../../lib/locale";
import { param, type SearchParams } from "../../lib/page";
import { createProperty } from "../actions/master-data";
import { ErrorBanner } from "../_components/error-banner";

export default async function PropertiesPage({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await getTranslate();
  const sp = await searchParams;
  const properties = await apiGet<Property[]>("/properties");
  return (
    <main>
      <h1>{t("nav.properties")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {properties.length === 0 ? (
        <p className="muted">{t("properties.empty")}</p>
      ) : (
        <ul>
          {properties.map((p) => (
            <li key={p.id}>
              <Link href={`/properties/${p.id}`}>{p.name}</Link>
            </li>
          ))}
        </ul>
      )}
      <h2>{t("properties.new")}</h2>
      <form action={createProperty} className="row">
        <label>
          {t("field.name")}
          <input name="name" required />
        </label>
        <button type="submit">{t("action.create")}</button>
      </form>
    </main>
  );
}
