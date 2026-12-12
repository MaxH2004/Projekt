import type { BankTransactionView, Deadline, RentCharge } from "@hv/contracts";
import { Badge, Card, Icon, PageHeader, ProgressBar, StatTile } from "@hv/ui";
import Link from "next/link";
import { DeadlineList } from "../../components/deadline-list";
import { apiGet } from "../../lib/api";
import { getTranslate } from "../../lib/locale";
import { formatMoney, today } from "../../lib/money";
import { loadPortfolio } from "../../lib/portfolio";

export default async function OverviewPage() {
  const { locale, t } = await getTranslate();
  const [portfolio, open, bank, deadlines] = await Promise.all([
    loadPortfolio(),
    apiGet<RentCharge[]>("/charges?status=open"),
    apiGet<BankTransactionView[]>("/bank-transactions?status=open"),
    apiGet<Deadline[]>("/deadlines"),
  ]);
  const day = today();
  const overdue = open.filter((c) => c.dueDate <= day);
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

  return (
    <>
      <PageHeader
        title={t("overview.title")}
        subtitle={t("overview.subtitle")}
        actions={
          <div className="quick-bar">
            <Link className="button" href="/properties">
              <Icon name="plus" size={14} /> {t("properties.new")}
            </Link>
            <Link className="button secondary-btn" href="/bank">
              <Icon name="bank" size={14} /> {t("overview.action.bankImport")}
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
      <div className="stats">
        <Link href="/properties" className="stat">
          <StatTile
            value={totalUnits}
            label={t("overview.units")}
            hint={totalUnits > 0 ? t("overview.occupancy", { rented: rentedUnits, total: totalUnits, percent: occupancyPct }) : undefined}
            icon={<Icon name="building" />}
            footer={totalUnits > 0 ? <ProgressBar value={occupancyPct} label={t("overview.units")} /> : undefined}
          />
        </Link>
        <Link href="/tenancies" className="stat">
          <StatTile
            value={running.length}
            label={t("overview.runningTenancies")}
            hint={totalUnits > 0 ? t("overview.vacant", { count: vacantUnits }) : undefined}
            icon={<Icon name="contract" />}
          />
        </Link>
        <Link href="/rent" className="stat">
          <StatTile
            value={formatMoney(monthlyTargetCents, locale)}
            label={t("overview.monthlyTarget")}
            hint={t("overview.monthlyTargetHint")}
            icon={<Icon name="wallet" />}
          />
        </Link>
        <Link href="/rent" className={overdueTotal > 0 ? "stat warn" : "stat ok"}>
          <StatTile
            value={formatMoney(overdueTotal, locale)}
            label={t("overview.overdue")}
            hint={overdueTotal === 0 ? t("overview.allSettled") : undefined}
            icon={<Icon name={overdueTotal > 0 ? "alert" : "check"} />}
            tone={overdueTotal > 0 ? "warn" : "ok"}
          />
        </Link>
        <Link href="/bank" className={bank.length > 0 ? "stat warn" : "stat"}>
          <StatTile
            value={bank.length}
            label={t("overview.openTransactions")}
            hint={bank.length === 0 ? t("overview.allBooked") : undefined}
            icon={<Icon name="bank" />}
            tone={bank.length > 0 ? "warn" : "default"}
          />
        </Link>
      </div>
      <div className="cockpit-grid">
        <div className="cockpit-main">
          <Card title={t("overview.overdueByTenancy")}>
            {byTenancy.size === 0 ? (
              <p className="muted">{t("overview.nothingOverdue")}</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{t("field.tenancy")}</th>
                    <th className="num">{t("field.open")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...byTenancy].map(([id, cents]) => (
                    <tr key={id} className="overdue">
                      <td>
                        <Link href={`/tenancies/${id}`}>{portfolio.tenancyLabel(id)}</Link>
                      </td>
                      <td className="num">{formatMoney(cents, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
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
              <table>
                <thead>
                  <tr>
                    <th>{t("field.property")}</th>
                    <th className="num">{t("overview.units")}</th>
                  </tr>
                </thead>
                <tbody>
                  {portfolio.properties.map((prop) => {
                    const propUnits = portfolio.units.filter((u) => u.propertyId === prop.id);
                    const propRented = propUnits.filter((u) => rentedUnitIds.has(u.id)).length;
                    return (
                      <tr key={prop.id}>
                        <td>
                          <Link href={`/properties/${prop.id}`}>{prop.name}</Link>
                        </td>
                        <td className="num">
                          <Badge
                            label={t("overview.unitsRented", { rented: propRented, total: propUnits.length })}
                            tone={propUnits.length > 0 && propRented === propUnits.length ? "ok" : "default"}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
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
