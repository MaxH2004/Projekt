import { RENT_COMPONENT_KINDS, type RentItem, type TenancyBalance } from "@hv/contracts";
import { notFound } from "next/navigation";
import { apiGet } from "../../../lib/api";
import { loadDirectory } from "../../../lib/directory";
import { getTranslate } from "../../../lib/locale";
import type { MessageKey } from "../../../lib/messages";
import { formatCents, formatDate, formatMonth } from "../../../lib/money";
import { param, type SearchParams } from "../../../lib/page";
import { changeRent, endTenancy } from "../../actions/master-data";
import { ErrorBanner } from "../../_components/error-banner";

export default async function TenancyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { locale, t } = await getTranslate();
  const { id } = await params;
  const sp = await searchParams;
  const dir = await loadDirectory();
  const tenancy = dir.tenancies.find((x) => x.id === id);
  if (!tenancy) notFound();
  const [balance, items] = await Promise.all([apiGet<TenancyBalance>(`/tenancies/${id}/balance`), apiGet<RentItem[]>(`/rent-items?tenancyId=${id}`)]);
  const money = (cents: number) => formatCents(cents, locale);

  return (
    <main>
      <h1>{dir.tenancyLabel(tenancy)}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      <p>
        {formatDate(tenancy.startDate, locale)} – {tenancy.endDate ? formatDate(tenancy.endDate, locale) : t("tenancies.ongoing")} ·{" "}
        {t(`proration.${tenancy.proration}` as MessageKey)}
      </p>
      <dl className="figures">
        <div>
          <dt>{t("balance.owed")}</dt>
          <dd>{money(balance.owedCents)}</dd>
        </div>
        <div>
          <dt>{t("balance.paid")}</dt>
          <dd>{money(balance.paidCents)}</dd>
        </div>
        <div>
          <dt>{t("balance.open")}</dt>
          <dd className={balance.openCents > 0 ? "warn" : undefined}>{money(balance.openCents)}</dd>
        </div>
        <div>
          <dt>{t("balance.credit")}</dt>
          <dd>{money(balance.creditCents)}</dd>
        </div>
      </dl>

      <h2>{t("tenancies.rentNow")}</h2>
      <ul>
        {RENT_COMPONENT_KINDS.map((kind) => (
          <li key={kind}>
            {t(`rent.${kind}` as MessageKey)}: {tenancy.rent[kind] === undefined ? "–" : money(tenancy.rent[kind]!)}
          </li>
        ))}
      </ul>

      <h2>{t("tenancies.account")}</h2>
      {items.length === 0 ? (
        <p className="muted">{t("tenancies.noCharges")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("field.month")}</th>
              <th>{t("field.component")}</th>
              <th className="num">{t("balance.owed")}</th>
              <th className="num">{t("balance.paid")}</th>
              <th className="num">{t("balance.open")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={`${item.month}-${item.kind}`}>
                <td>{formatMonth(item.month, locale)}</td>
                <td>{t(`rent.${item.kind}` as MessageKey)}</td>
                <td className="num">{money(item.owedCents)}</td>
                <td className="num">{money(item.paidCents)}</td>
                <td className={item.openCents > 0 ? "num warn" : "num"}>{money(item.openCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>{t("tenancies.changeRent")}</h2>
      <p className="muted">{t("tenancies.changeRentHint")}</p>
      <form action={changeRent} className="row">
        <input type="hidden" name="tenancyId" value={id} />
        <label>
          {t("field.component")}
          <select name="kind">
            {RENT_COMPONENT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`rent.${kind}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("field.amount")}
          <input name="amountCents" inputMode="decimal" required />
        </label>
        <label>
          {t("field.validFrom")}
          <input name="validFrom" type="date" required />
        </label>
        <button type="submit">{t("action.save")}</button>
      </form>

      <h2>{t("tenancies.end")}</h2>
      <form action={endTenancy} className="row">
        <input type="hidden" name="tenancyId" value={id} />
        <label>
          {t("field.endDate")}
          <input name="endDate" type="date" required defaultValue={tenancy.endDate ?? undefined} />
        </label>
        <button type="submit">{t("action.save")}</button>
      </form>
    </main>
  );
}
