import type { Account, AnlageVReport, IncomeStatement, Section35aReport } from "@hv/contracts";
import { Badge, Card, PageHeader } from "@hv/ui";
import { Fragment } from "react";
import { apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { accountName } from "../../../lib/messages";
import { formatDate, formatMoney, today } from "../../../lib/money";
import { loadPortfolio } from "../../../lib/portfolio";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const { locale, t } = await getTranslate();
  const requested = (await searchParams).year;
  const parsedYear = requested && /^\d{4}$/.test(requested) ? Number(requested) : NaN;
  const year = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100 ? String(parsedYear) : today().slice(0, 4);
  const [portfolio, accounts, statement, anlageV, section35a] = await Promise.all([
    loadPortfolio(),
    apiGet<Account[]>("/accounts"),
    apiGet<IncomeStatement>(`/reports/income-statement?from=${year}-01-01&to=${year}-12-31`),
    apiGet<AnlageVReport>(`/tax/anlage-v?year=${year}`),
    apiGet<Section35aReport>(`/tax/section-35a?year=${year}`),
  ]);
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));
  const propertyName = (id: string | null) => (id ? (portfolio.properties.find((x) => x.id === id)?.name ?? "–") : t("reports.noProperty"));
  const money = (cents: number) => formatMoney(cents, locale);

  return (
    <>
      <PageHeader
        title={t("reports.title", { year })}
        subtitle={t("reports.hint")}
        actions={
          <form className="year-picker">
            <input name="year" type="number" min={2000} max={2100} defaultValue={year} aria-label={t("field.year")} />
            <button type="submit" className="secondary">
              {t("action.show")}
            </button>
          </form>
        }
      />

      {statement.properties.length === 0 ? <p className="card muted">{t("reports.empty")}</p> : null}
      {statement.properties.map((p) => (
        <section className="card" key={p.propertyId ?? "none"}>
          <h2>{propertyName(p.propertyId)}</h2>
          <table>
            <tbody>
              {(["income", "expense"] as const).map((type) => (
                <Fragment key={type}>
                  <tr className="group">
                    <th colSpan={2}>{t(type === "income" ? "reports.income" : "reports.expenses")}</th>
                  </tr>
                  {p.accounts
                    .filter((a) => a.type === type)
                    .map((a) => {
                      const account = accountByCode.get(a.code);
                      return (
                        <tr key={`${type}-${a.code}`}>
                          <td>
                            {a.code} {account ? accountName(t, account) : ""}
                          </td>
                          <td className="num">{money(a.amountCents)}</td>
                        </tr>
                      );
                    })}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>{t("reports.income")}</th>
                <td className="num">{money(p.incomeCents)}</td>
              </tr>
              <tr>
                <th>{t("reports.expenses")}</th>
                <td className="num">{money(-p.expenseCents)}</td>
              </tr>
              <tr className="total">
                <th>{t("reports.result")}</th>
                <td className="num">{money(p.resultCents)}</td>
              </tr>
            </tfoot>
          </table>
        </section>
      ))}

      <Card
        title={t("tax.anlageV.title", { year })}
        subtitle={t("tax.anlageV.hint")}
        actions={
          <div className="quick-bar">
            <a className="button" href={`/reports/anlage-v?year=${year}&format=csv`}>
              {t("tax.anlageV.exportCsv")}
            </a>
            <a className="button secondary-btn" href={`/reports/anlage-v?year=${year}&format=json`}>
              {t("tax.anlageV.exportJson")}
            </a>
          </div>
        }
      >
        {anlageV.properties.length === 0 ? (
          <p className="muted">{t("reports.empty")}</p>
        ) : (
          anlageV.properties.map((p) => (
            <div key={p.propertyId ?? "none"} className="tax-block">
              <h3>{propertyName(p.propertyId)}</h3>
              <table>
                <tbody>
                  {(["income", "expense"] as const).map((type) => (
                    <Fragment key={type}>
                      <tr className="group">
                        <th colSpan={2}>{t(type === "income" ? "reports.income" : "reports.expenses")}</th>
                      </tr>
                      {p.lines
                        .filter((line) => line.type === type)
                        .map((line) => (
                          <tr key={line.lineKey}>
                            <td>
                              {t(`anlageV.${line.lineKey}`)} <span className="muted small">({line.accounts.join(", ")})</span>
                            </td>
                            <td className="num">{money(line.amountCents)}</td>
                          </tr>
                        ))}
                    </Fragment>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th>{t("reports.income")}</th>
                    <td className="num">{money(p.incomeCents)}</td>
                  </tr>
                  <tr>
                    <th>{t("reports.expenses")}</th>
                    <td className="num">{money(-p.expenseCents)}</td>
                  </tr>
                  <tr className="total">
                    <th>{t("reports.result")}</th>
                    <td className="num">{money(p.resultCents)}</td>
                  </tr>
                </tfoot>
              </table>
              {p.entries.length > 0 ? (
                <details>
                  <summary>{t("tax.anlageV.entries", { count: p.entries.length })}</summary>
                  <table>
                    <thead>
                      <tr>
                        <th>{t("field.bookingDate")}</th>
                        <th>{t("field.account")}</th>
                        <th>{t("field.description")}</th>
                        <th className="num">{t("field.amount")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.entries.map((e, i) => (
                        <tr key={`${e.entryId ?? "adj"}-${i}`}>
                          <td>{formatDate(e.bookingDate, locale)}</td>
                          <td>{e.accountCode}</td>
                          <td>
                            {t(`anlageV.${e.lineKey}`)}
                            {e.description && e.description !== e.lineKey ? <span className="muted small"> · {e.description}</span> : null}
                            {e.adjustment !== "none" ? <Badge label={t(`tax.adjustment.${e.adjustment}`)} tone="warn" /> : null}
                          </td>
                          <td className="num">{money(e.amountCents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              ) : null}
            </div>
          ))
        )}
      </Card>

      <Card title={t("tax.section35a.title", { year })} subtitle={t("tax.section35a.hint")}>
        {section35a.properties.length === 0 ? (
          <p className="muted">{t("tax.section35a.empty")}</p>
        ) : (
          section35a.properties.map((p) => (
            <div key={p.propertyId} className="tax-block">
              <h3>{propertyName(p.propertyId)}</h3>
              <dl className="facts">
                <div className="fact">
                  <dt>{t("field.section35aHousehold")}</dt>
                  <dd>{money(p.totalHouseholdCents)}</dd>
                </div>
                <div className="fact">
                  <dt>{t("field.section35aCraftsman")}</dt>
                  <dd>{money(p.totalCraftsmanCents)}</dd>
                </div>
              </dl>
              {p.tenancyShares.length > 0 ? (
                <table>
                  <thead>
                    <tr>
                      <th>{t("field.tenancy")}</th>
                      <th className="num">{t("field.section35aHousehold")}</th>
                      <th className="num">{t("field.section35aCraftsman")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.tenancyShares.map((s) => (
                      <tr key={`${s.settlementId}-${s.tenancyId}`}>
                        <td>{portfolio.tenancyLabel(s.tenancyId)}</td>
                        <td className="num">{money(s.householdCents)}</td>
                        <td className="num">{money(s.craftsmanCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          ))
        )}
      </Card>
    </>
  );
}
