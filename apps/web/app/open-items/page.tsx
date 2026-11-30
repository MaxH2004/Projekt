import Link from "next/link";
import type { RentItem } from "@hv/contracts";
import { apiGet } from "../../lib/api";
import { loadDirectory } from "../../lib/directory";
import { getTranslate } from "../../lib/locale";
import type { MessageKey } from "../../lib/messages";
import { formatCents, formatMonth } from "../../lib/money";
import { param, type SearchParams } from "../../lib/page";
import { generateCharges } from "../actions/finance";
import { ErrorBanner } from "../_components/error-banner";

export default async function OpenItemsPage({ searchParams }: { searchParams: SearchParams }) {
  const { locale, t } = await getTranslate();
  const sp = await searchParams;
  const [items, dir] = await Promise.all([apiGet<RentItem[]>("/rent-items?open=true"), loadDirectory()]);
  const total = items.reduce((sum, i) => sum + i.openCents, 0);
  const created = param(sp, "created");
  const thisMonth = new Date().toISOString().slice(0, 7);

  return (
    <main>
      <h1>{t("nav.openItems")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {created !== undefined ? (
        <p role="status" className="ok">
          {t("openItems.generated", { created })}
        </p>
      ) : null}
      <p>
        {t("openItems.total")}: <strong>{formatCents(total, locale)}</strong>
      </p>
      {items.length === 0 ? (
        <p className="muted">{t("openItems.empty")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("field.tenancy")}</th>
              <th>{t("field.month")}</th>
              <th>{t("field.component")}</th>
              <th className="num">{t("balance.open")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const tenancy = dir.tenancies.find((x) => x.id === item.tenancyId);
              return (
                <tr key={`${item.tenancyId}-${item.month}-${item.kind}`}>
                  <td>
                    <Link href={`/tenancies/${item.tenancyId}`}>{tenancy ? dir.tenancyLabel(tenancy) : item.tenancyId}</Link>
                  </td>
                  <td>{formatMonth(item.month, locale)}</td>
                  <td>{t(`rent.${item.kind}` as MessageKey)}</td>
                  <td className="num">{formatCents(item.openCents, locale)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <h2>{t("openItems.generate")}</h2>
      <p className="muted">{t("openItems.generateHint")}</p>
      <form action={generateCharges} className="row">
        <label>
          {t("field.month")}
          <input name="month" type="month" defaultValue={thisMonth} required />
        </label>
        <button type="submit">{t("openItems.generateButton")}</button>
      </form>
    </main>
  );
}
