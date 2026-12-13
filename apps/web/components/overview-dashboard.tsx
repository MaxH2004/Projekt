import type { BankTransactionView, Deadline, RentCharge } from "@hv/contracts";
import { Badge, Card, Icon, PageHeader, ProgressBar } from "@hv/ui";
import Link from "next/link";
import { apiGet } from "../lib/api";
import { getTranslate } from "../lib/locale";
import { formatMoney, today } from "../lib/money";
import { loadPortfolio } from "../lib/portfolio";
import { DeadlineList } from "./deadline-list";

export async function OverviewDashboard() {
  const { locale, t } = await getTranslate();
  const [portfolio, open, bank, deadlines] = await Promise.all([
    loadPortfolio(),
    apiGet<RentCharge[]>("/charges?status=open"),
    apiGet<BankTransactionView[]>("/bank-transactions?status=open"),
    apiGet<Deadline[]>("/deadlines"),
  ]);
  const day = today();
  const overdue = open.filter((c) => c.dueDate < day);
  const overdueTotal = overdue.reduce((s, c) => s + c.openCents, 0);
  const running = portfolio.tenancies.filter((tn) => tn.startDate <= day && (tn.endDate === null || tn.endDate >= day));
  const rentedUnitIds = new Set(running.map((tn) => tn.unitId));
  const totalUnits = portfolio.units.length;
  const rentedUnits = portfolio.units.filter((u) => rentedUnitIds.has(u.id)).length;
  const vacantUnits = Math.max(0, totalUnits - rentedUnits);
  const occupancyPct = totalUnits > 0 ? Math.round((rentedUnits / totalUnits) * 100) : 0;
  const monthlyTargetCents = running.reduce(
    (sum, tn) => sum + (tn.rent.base_rent ?? 0) + (tn.rent.operating_cost_advance ?? 0) + (tn.rent.heating_cost_advance ?? 0),
    0,
  );

  const byTenancy = new Map<string, number>();
  for (const c of overdue) byTenancy.set(c.tenancyId, (byTenancy.get(c.tenancyId) ?? 0) + c.openCents);

  const actionCount = byTenancy.size + (bank.length > 0 ? 1 : 0);

  return (
    <>
      <PageHeader
        title={t("overview.title")}
        subtitle={t("overview.subtitle")}
        actions={
          <div className="quick-bar">
            <Link className="button secondary-btn" href="/bank">
              <Icon name="bank" size={14} /> {t("overview.action.bankImport")}
            </Link>
            <Link className="button secondary-btn" href="/expenses">
              <Icon name="receipt" size={14} /> {t("overview.action.recordExpense")}
            </Link>
            <Link className="button" href="/settlements">
              <Icon name="calculator" size={14} /> {t("overview.action.settlement")}
            </Link>
          </div>
        }
      />

      {portfolio.properties.length === 0 ? (
        <section className="card callout">
          <h2>{t("overview.start.title")}</h2>
          <p>{t("overview.start.text")}</p>
          <Link className="button" href="/properties">
            {t("overview.start.action")}
          </Link>
        </section>
      ) : null}

      <div className="vp-kpi-grid">
        <Link href="/properties" className="vp-kpi">
          <div className="vp-kpi-top">
            <span className="vp-kpi-label">{t("overview.kpi.occupancy")}</span>
            <span className="vp-kpi-icon vp-kpi-icon-accent">
              <Icon name="building" size={16} />
            </span>
          </div>
          <div className="vp-kpi-value">{occupancyPct} %</div>
          {totalUnits > 0 ? <ProgressBar value={occupancyPct} label={t("overview.units")} /> : null}
          <div className="vp-kpi-foot">
            {totalUnits > 0
              ? `${t("overview.occupancy", { rented: rentedUnits, total: totalUnits, percent: occupancyPct })} · ${t("overview.vacant", { count: vacantUnits })}`
              : t("overview.units")}
          </div>
        </Link>

        <Link href="/tenancies" className="vp-kpi">
          <div className="vp-kpi-top">
            <span className="vp-kpi-label">{t("overview.monthlyTarget")}</span>
            <span className="vp-kpi-icon vp-kpi-icon-ok">
              <Icon name="wallet" size={16} />
            </span>
          </div>
          <div className="vp-kpi-value">{formatMoney(monthlyTargetCents, locale)}</div>
          <div className="vp-kpi-foot">
            <span className="vp-pill vp-pill-ok">
              {running.length} {t("overview.runningTenancies")}
            </span>
          </div>
        </Link>

        <Link href="/rent" className={overdueTotal > 0 ? "vp-kpi vp-kpi-warn" : "vp-kpi vp-kpi-ok"}>
          <div className="vp-kpi-top">
            <span className="vp-kpi-label">{t("overview.overdue")}</span>
            <span className={overdueTotal > 0 ? "vp-kpi-icon vp-kpi-icon-warn" : "vp-kpi-icon vp-kpi-icon-ok"}>
              <Icon name={overdueTotal > 0 ? "alert" : "check"} size={16} />
            </span>
          </div>
          <div className="vp-kpi-value">{formatMoney(overdueTotal, locale)}</div>
          <div className="vp-kpi-foot">
            {overdueTotal > 0 ? (
              <span className="vp-pill vp-pill-warn">{t("overview.kpi.overdueCount", { count: overdue.length })}</span>
            ) : (
              <span className="vp-pill vp-pill-ok">{t("overview.allSettled")}</span>
            )}
          </div>
        </Link>

        <Link href="/bank" className={bank.length > 0 ? "vp-kpi vp-kpi-accent" : "vp-kpi"}>
          <div className="vp-kpi-top">
            <span className="vp-kpi-label">{t("overview.openTransactions")}</span>
            <span className={bank.length > 0 ? "vp-kpi-icon vp-kpi-icon-accent" : "vp-kpi-icon vp-kpi-icon-ok"}>
              <Icon name="bank" size={16} />
            </span>
          </div>
          <div className="vp-kpi-value">{bank.length}</div>
          <div className="vp-kpi-foot">
            {bank.length > 0 ? (
              <span className="vp-pill vp-pill-accent">{t("overview.kpi.bankReady")}</span>
            ) : (
              <span className="vp-pill vp-pill-ok">{t("overview.allBooked")}</span>
            )}
          </div>
        </Link>
      </div>

      <div className="cockpit-grid">
        <div className="cockpit-main">
          <Card
            title={t("overview.actionNeeded")}
            actions={
              actionCount > 0 ? (
                <Badge label={t("shell.notificationsOpen", { count: actionCount })} tone="warn" />
              ) : (
                <Badge label={t("overview.allSettled")} tone="ok" />
              )
            }
          >
            {actionCount === 0 ? (
              <div className="vp-clean-state">
                <span className="vp-kpi-icon vp-kpi-icon-ok">
                  <Icon name="check" size={16} />
                </span>
                <div>
                  <strong>{t("overview.nothingOverdue")}</strong>
                  <div className="muted small">{t("overview.allBooked")}</div>
                </div>
              </div>
            ) : (
              <div className="vp-action-list">
                {[...byTenancy].map(([id, cents]) => (
                  <Link key={id} href={`/tenancies/${id}`} className="vp-action-row vp-action-warn">
                    <span className="vp-action-copy">
                      <strong>{portfolio.tenancyLabel(id)}</strong>
                      <span className="muted small">{t("overview.overdueByTenancy")}</span>
                    </span>
                    <span className="vp-action-right">
                      <strong className="num">{formatMoney(cents, locale)}</strong>
                      <span className="vp-action-link">{t("action.show")} →</span>
                    </span>
                  </Link>
                ))}
                {bank.length > 0 ? (
                  <Link href="/bank" className="vp-action-row vp-action-accent">
                    <span className="vp-action-copy">
                      <strong>{t("shell.notif.bankTitle", { count: bank.length })}</strong>
                      <span className="muted small">{t("shell.notif.bankDetail")}</span>
                    </span>
                    <span className="vp-action-right">
                      <span className="vp-action-link">{t("overview.action.bankImport")} →</span>
                    </span>
                  </Link>
                ) : null}
              </div>
            )}
          </Card>

          {portfolio.properties.length > 0 ? (
            <Card
              title={t("overview.portfolio")}
              actions={
                <Link href="/properties" className="small">
                  {t("overview.portfolioAll")}
                </Link>
              }
            >
              <div className="vp-property-list">
                {portfolio.properties.map((prop) => {
                  const propUnits = portfolio.units.filter((u) => u.propertyId === prop.id);
                  const propRented = propUnits.filter((u) => rentedUnitIds.has(u.id)).length;
                  const propPct = propUnits.length > 0 ? Math.round((propRented / propUnits.length) * 100) : 0;
                  return (
                    <Link key={prop.id} href={`/properties/${prop.id}`} className="vp-property-row">
                      <div className="vp-property-main">
                        <span className="vp-property-icon">
                          <Icon name="building" size={16} />
                        </span>
                        <div className="vp-property-copy">
                          <strong>{prop.name}</strong>
                          <span className="muted small">
                            {t("overview.unitsRented", { rented: propRented, total: propUnits.length })}
                          </span>
                        </div>
                      </div>
                      <div className="vp-property-meta">
                        <div className="vp-property-bar">
                          <ProgressBar value={propPct} label={prop.name} />
                        </div>
                        <Badge
                          label={`${propPct} %`}
                          tone={propUnits.length > 0 && propRented === propUnits.length ? "ok" : "default"}
                        />
                      </div>
                    </Link>
                  );
                })}
              </div>
            </Card>
          ) : null}
        </div>

        <div className="cockpit-side">
          <Card
            title={t("deadlines.next")}
            actions={
              <Link href="/deadlines" className="small">
                {t("action.show")}
              </Link>
            }
          >
            {deadlines.length === 0 ? (
              <p className="muted">{t("deadlines.empty")}</p>
            ) : (
              <DeadlineList deadlines={deadlines.slice(0, 5)} portfolio={portfolio} locale={locale} t={t} />
            )}
          </Card>

          <Card title={t("overview.quickActions")}>
            <div className="quick-list">
              <Link href="/properties" className="quick-item">
                <Icon name="plus" />
                <span>{t("properties.new")}</span>
              </Link>
              <Link href="/bank" className="quick-item">
                <Icon name="bank" />
                <span>{t("overview.action.bankImport")}</span>
              </Link>
              <Link href="/expenses" className="quick-item">
                <Icon name="receipt" />
                <span>{t("overview.action.recordExpense")}</span>
              </Link>
              <Link href="/settlements" className="quick-item">
                <Icon name="calculator" />
                <span>{t("overview.action.settlement")}</span>
              </Link>
              <Link href="/reports" className="quick-item">
                <Icon name="chart" />
                <span>{t("overview.action.reports")}</span>
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
