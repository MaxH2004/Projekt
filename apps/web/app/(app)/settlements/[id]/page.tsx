import type { Settlement } from "@hv/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Field } from "../../../../components/field";
import { ActionButton, Form } from "../../../../components/form";
import { ApiFailure, apiGet } from "../../../../lib/api";
import { getTranslate } from "../../../../lib/locale";
import { formatDate, formatMoney, today } from "../../../../lib/money";
import { cancelSettlement, refundCredit } from "../../../actions/finance";
import { loadPortfolio } from "../../../../lib/portfolio";

export default async function SettlementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { locale, t } = await getTranslate();
  let settlement: Settlement;
  try {
    settlement = await apiGet<Settlement>(`/settlements/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof ApiFailure && err.code === "not_found") notFound();
    throw err;
  }
  const portfolio = await loadPortfolio();
  const property = portfolio.properties.find((p) => p.id === settlement.propertyId);
  const money = (cents: number) => formatMoney(cents, locale);
  const { result } = settlement;
  const statementByTenancy = new Map(result.statements.map((s) => [s.tenancyId, s]));
  const correctionByTenancy = new Map(result.correction?.lines.map((l) => [l.tenancyId, l]) ?? []);
  const tenancyIds = [...new Set([...result.statements.map((s) => s.tenancyId), ...(result.correction?.lines.map((l) => l.tenancyId) ?? [])])];
  const active = !settlement.cancelled && !settlement.superseded;

  return (
    <>
      <p className="breadcrumb">
        <Link href="/settlements">{t("settlements.title")}</Link>
      </p>
      <h1>
        {property?.name} · {formatDate(settlement.from, locale)} – {formatDate(settlement.to, locale)}
      </h1>
      <p className="muted">
        {t("settlements.finalizedOn", { date: formatDate(settlement.createdAt.slice(0, 10), locale) })} · {t("settlements.deadline", { date: formatDate(result.deadline, locale) })}
      </p>
      {settlement.cancelled ? <p className="card callout">{t("settlements.cancelledHint")}</p> : null}
      {settlement.superseded ? <p className="card callout">{t("settlements.supersededHint")}</p> : null}
      {settlement.correctsSettlementId ? (
        <p className="card callout">
          {t("settlements.correctsHint")}{" "}
          <Link href={`/settlements/${settlement.correctsSettlementId}`}>{t("settlements.previousLink")}</Link>
        </p>
      ) : null}
      <section className="card">
        <h2>{t("settlements.statements")}</h2>
        <table>
          <thead>
            <tr>
              <th>{t("field.tenancy")}</th>
              <th className="num">{t("settlements.costShare")}</th>
              <th className="num">{t("settlements.advancesPaid")}</th>
              <th className="num">{t("settlements.balance")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tenancyIds.map((tenancyId) => {
              const s = statementByTenancy.get(tenancyId);
              const corr = correctionByTenancy.get(tenancyId);
              const totalCents = s?.totalCents ?? 0;
              const advancesPaidCents = s?.advancesPaidCents ?? 0;
              const balanceCents = s?.balanceCents ?? 0;
              const effectiveBalance = corr ? corr.deltaBalanceCents : balanceCents;
              return (
                <tr key={tenancyId}>
                  <td>
                    <Link href={`/tenancies/${tenancyId}`}>{portfolio.tenancyLabel(tenancyId)}</Link>
                  </td>
                  <td className="num">{money(totalCents)}</td>
                  <td className="num">{money(advancesPaidCents)}</td>
                  <td className="num">
                    {balanceCents >= 0 ? t("settlements.toPay", { amount: money(balanceCents) }) : t("settlements.toRefund", { amount: money(-balanceCents) })}
                    {corr ? (
                      <div className="muted small">
                        {t("settlements.correctionDelta")}:{" "}
                        {corr.deltaBalanceCents >= 0 ? t("settlements.toPay", { amount: money(corr.deltaBalanceCents) }) : t("settlements.toRefund", { amount: money(-corr.deltaBalanceCents) })}
                      </div>
                    ) : null}
                  </td>
                  <td className="actions">
                    {active && s ? (
                      <>
                        <a href={`/settlements/${settlement.id}/statement/${tenancyId}`} target="_blank" rel="noopener">
                          {t("settlements.openStatement")}
                        </a>{" "}
                        <a href={`/settlements/${settlement.id}/statement/${tenancyId}?format=pdf`} className="button secondary-btn">
                          {t("action.downloadPdf")}
                        </a>
                      </>
                    ) : null}
                    {effectiveBalance < 0 && active ? (
                      settlement.refundIds[tenancyId] ? (
                        <div className="ok small">{t("settlements.creditPaidOut")}</div>
                      ) : (
                        <details>
                          <summary>{t("settlements.payOutCredit")}</summary>
                          <Form action={refundCredit.bind(null, tenancyId, settlement.id)} submit={t("settlements.payOutCredit")} className="form compact">
                            <Field label={t("field.paidOn")}>
                              <input name="paidOn" type="date" required defaultValue={today()} />
                            </Field>
                          </Form>
                        </details>
                      )
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th>{t("settlements.landlordShare")}</th>
              <td className="num">{money(result.landlordCents)}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
        {active ? <p className="muted">{t("settlements.chargesHint", { date: formatDate(settlement.dueDate, locale) })}</p> : null}
      </section>
      {active && !settlement.correctsSettlementId ? (
        <section className="card">
          <h2>{t("settlements.cancel")}</h2>
          <p className="muted">{t("settlements.cancelHint")}</p>
          <ActionButton action={cancelSettlement.bind(null, settlement.id)} label={t("settlements.cancel")} confirm={t("settlements.cancelConfirm")} />
        </section>
      ) : null}
      <section className="card">
        <h2>{t("settlements.costs")}</h2>
        <table>
          <tbody>
            {result.costs.map((c) => (
              <tr key={c.category}>
                <td>{t(`category.${c.category}`)}</td>
                <td>{t(`settlementKey.${c.key}`)}</td>
                <td className="num">{money(c.amountCents)}</td>
              </tr>
            ))}
            {result.heating && result.heating.heatingTotalCents > 0 ? (
              <tr>
                <td>{t("category.heating")}</td>
                <td>{t("settlements.heatingShareSummary", { share: result.heating.heatingConsumptionSharePercent })}</td>
                <td className="num">{money(result.heating.heatingTotalCents)}</td>
              </tr>
            ) : null}
            {result.heating && result.heating.hotWaterTotalCents > 0 ? (
              <tr>
                <td>{t("category.hot_water")}</td>
                <td>{t("settlements.heatingShareSummary", { share: result.heating.hotWaterConsumptionSharePercent })}</td>
                <td className="num">{money(result.heating.hotWaterTotalCents)}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {result.heating?.co2 ? (
          <p className="muted small">
            {result.heating.co2.tier === 0
              ? t("settlements.co2SummaryNonResidential", {
                  landlordPercent: result.heating.co2.landlordPercent,
                  landlordAmount: money(result.heating.co2.landlordShareCents),
                  tenantPercent: result.heating.co2.tenantPercent,
                  tenantAmount: money(result.heating.co2.tenantShareCents),
                })
              : t("settlements.co2Summary", {
                  tier: result.heating.co2.tier,
                  landlordPercent: result.heating.co2.landlordPercent,
                  landlordAmount: money(result.heating.co2.landlordShareCents),
                  tenantPercent: result.heating.co2.tenantPercent,
                  tenantAmount: money(result.heating.co2.tenantShareCents),
                })}
          </p>
        ) : null}
      </section>
    </>
  );
}
