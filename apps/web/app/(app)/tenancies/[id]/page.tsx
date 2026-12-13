import {
  DUNNING_LEVELS,
  PRORATION_METHODS,
  RENT_CHANGE_MODES,
  RENT_COMPONENT_KINDS,
  type CreditRefund,
  type DepositInterest,
  type DocumentInfo,
  type OrganizationDetails,
  type Payment,
  type PaymentReminderRecord,
  type RentCharge,
  type TenancyBalance,
} from "@hv/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Documents } from "../../../../components/documents";
import { Field } from "../../../../components/field";
import { ActionButton, Form } from "../../../../components/form";
import { apiGet } from "../../../../lib/api";
import { getTranslate } from "../../../../lib/locale";
import { formatDate, formatMonth, formatMoney, moneyInput, today } from "../../../../lib/money";
import { loadPortfolio, personName } from "../../../../lib/portfolio";
import { applyCredit, cancelCharge, deletePaymentReminder, recordPayment, recordPaymentReminder, refundCredit, reversePayment, reverseRefund } from "../../../actions/finance";
import { applyIndexedRent, changeRent, deleteTenancy, endTenancy, recordDepositInterest, reverseDepositInterest, setDeposit, setIndexBase, setOccupants, setProration } from "../../../actions/master-data";

export default async function TenancyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { locale, t } = await getTranslate();
  const portfolio = await loadPortfolio();
  const tenancy = portfolio.tenancy(id);
  if (!tenancy) notFound();
  const [charges, payments, balance, details, documents, refunds, depositInterest, reminders] = await Promise.all([
    apiGet<RentCharge[]>(`/charges?tenancyId=${id}`),
    apiGet<Payment[]>(`/payments?tenancyId=${id}`),
    apiGet<TenancyBalance>(`/tenancies/${id}/balance`),
    apiGet<OrganizationDetails>("/organization/details"),
    apiGet<DocumentInfo[]>(`/documents?tenancyId=${id}`),
    apiGet<CreditRefund[]>(`/tenancies/${id}/refunds`),
    apiGet<DepositInterest[]>(`/tenancies/${id}/deposit-interest`),
    apiGet<PaymentReminderRecord[]>(`/tenancies/${id}/reminders`),
  ]);
  const nextDunningLevel = reminders.length > 0 ? (Math.min(3, reminders[0]!.level + 1) as 1 | 2 | 3) : 1;
  const openCharges = charges.filter((c) => !c.cancelled && c.openCents > 0);
  const day = today();
  const overdue = charges.filter((c) => !c.cancelled && c.openCents > 0 && c.dueDate < day);
  const overdueCents = overdue.reduce((sum, c) => sum + c.openCents, 0);
  // Two weeks is a common choice for a first reminder, not a legal deadline; the user can change it.
  const payUntil = new Date(Date.parse(`${day}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
  const unit = portfolio.unit(tenancy.unitId);
  const money = (cents: number) => formatMoney(cents, locale);
  const facts: [string, string][] = [
    [t("field.unit"), unit ? `${unit.propertyName} · ${unit.label}` : "–"],
    [t("field.tenants"), tenancy.personIds.map((pid) => portfolio.person(pid)).filter((p) => p !== undefined).map(personName).join(", ")],
    [t("field.startDate"), formatDate(tenancy.startDate, locale)],
    [t("field.endDate"), tenancy.endDate ? formatDate(tenancy.endDate, locale) : t("tenancies.ongoing")],
    [t("field.rentType"), t(`rentType.${tenancy.rentType}`)],
    [t("field.proration"), t(`proration.${tenancy.proration}`)],
    [
      t("field.deposit"),
      [
        tenancy.depositCents === null ? null : money(tenancy.depositCents),
        tenancy.depositInterestCents ? `+ ${money(tenancy.depositInterestCents)} ${t("tenancies.depositInterestShort")}` : null,
        tenancy.depositHeld || null,
      ]
        .filter(Boolean)
        .join(" · ") || "–",
    ],
    [t("field.occupants"), tenancy.occupants === null ? "–" : String(tenancy.occupants)],
    ...RENT_COMPONENT_KINDS.map((kind): [string, string] => [t(`rentComponent.${kind}`), tenancy.rent[kind] === undefined ? "–" : money(tenancy.rent[kind]!)]),
  ];

  return (
    <>
      <p className="breadcrumb">
        <Link href="/tenancies">{t("tenancies.title")}</Link>
      </p>
      <h1>{portfolio.tenancyLabel(id)}</h1>
      <div className="stats">
        <div className="stat">
          <span className="stat-value">{money(balance.chargedCents)}</span>
          <span className="stat-label">{t("balance.charged")}</span>
        </div>
        <div className="stat">
          <span className="stat-value">{money(balance.paidCents)}</span>
          <span className="stat-label">{t("balance.paid")}</span>
        </div>
        <div className={balance.openCents > 0 ? "stat warn" : "stat"}>
          <span className="stat-value">{money(balance.openCents)}</span>
          <span className="stat-label">{t("balance.open")}</span>
        </div>
        <div className="stat">
          <span className="stat-value">{money(balance.creditCents)}</span>
          <span className="stat-label">{t("balance.credit")}</span>
        </div>
      </div>

      <section className="card">
        <h2>{t("tenancies.details")}</h2>
        {tenancy.depositExceedsLimit ? <p className="callout">{t("tenancies.depositLimitWarning")}</p> : null}
        <dl className="facts">
          {facts.map(([label, value]) => (
            <div key={label} className="fact">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {balance.creditCents > 0 ? (
        <section className="card callout">
          <h2>{t("credit.title")}</h2>
          <p>{t("credit.text", { amount: money(balance.creditCents) })}</p>
          {balance.openCents > 0 ? <ActionButton action={applyCredit.bind(null, id)} label={t("credit.apply")} className="primary" /> : null}
          <details>
            <summary>{t("credit.refund")}</summary>
            <Form action={refundCredit.bind(null, id, null)} submit={t("credit.refundSubmit")} className="form inline">
              <Field label={t("field.amount")}>
                <input name="amountCents" inputMode="decimal" required />
              </Field>
              <Field label={t("field.paidOn")}>
                <input name="paidOn" type="date" required defaultValue={today()} />
              </Field>
            </Form>
          </details>
        </section>
      ) : null}

      {overdue.length > 0 || reminders.length > 0 ? (
        <section className={overdue.length > 0 ? "card callout" : "card"}>
          <h2>{t("reminder.title")}</h2>
          {overdue.length > 0 ? (
            <>
              <p>{t("reminder.overdue", { count: overdue.length, amount: money(overdueCents) })}</p>
              {details.iban ? null : (
                <p className="muted">
                  {t("reminder.noIban")} <Link href="/account">{t("reminder.addIban")}</Link>
                </p>
              )}
              <Form action={recordPaymentReminder.bind(null, id)} submit={t("reminder.recordSubmit")} className="form inline">
                <input type="hidden" name="issuedOn" value={day} />
                <Field label={t("reminder.level")}>
                  <select name="level" defaultValue={String(nextDunningLevel)}>
                    {DUNNING_LEVELS.map((lvl) => (
                      <option key={lvl} value={String(lvl)}>
                        {t(`reminder.level.${lvl}`)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t("reminder.payUntil")}>
                  <input name="payUntil" type="date" required defaultValue={payUntil} />
                </Field>
                <Field label={t("reminder.fee")}>
                  <input name="fee" inputMode="decimal" placeholder="0,00" data-field="feeCents" />
                </Field>
                <Field label={t("field.description")}>
                  <input name="note" maxLength={500} />
                </Field>
              </Form>
              <form method="get" action={`/tenancies/${id}/reminder`} target="_blank" className="form inline">
                <input type="hidden" name="level" value={String(nextDunningLevel)} />
                <input type="hidden" name="payUntil" value={payUntil} />
                <div className="form-actions">
                  <button type="submit" className="secondary">
                    {t("reminder.open")}
                  </button>
                  <button type="submit" name="format" value="pdf" className="secondary">
                    {t("action.downloadPdf")}
                  </button>
                </div>
              </form>
            </>
          ) : null}
          {reminders.length > 0 ? (
            <>
              <h3>{t("reminder.history")}</h3>
              <table>
                <thead>
                  <tr>
                    <th>{t("field.bookingDate")}</th>
                    <th>{t("reminder.level")}</th>
                    <th>{t("reminder.payUntil")}</th>
                    <th className="num">{t("field.amount")}</th>
                    <th className="num">{t("reminder.fee")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {reminders.map((rem) => (
                    <tr key={rem.id}>
                      <td>{formatDate(rem.issuedOn, locale)}</td>
                      <td>
                        {t(`reminder.level.${rem.level}`)}
                        {rem.note ? <div className="muted small">{rem.note}</div> : null}
                      </td>
                      <td>{formatDate(rem.payUntil, locale)}</td>
                      <td className="num">{money(rem.totalOpenCents)}</td>
                      <td className="num">{rem.feeCents > 0 ? money(rem.feeCents) : "–"}</td>
                      <td className="actions">
                        <a href={`/tenancies/${id}/reminder?reminderId=${rem.id}`} target="_blank" rel="noopener">
                          {t("reminder.open")}
                        </a>{" "}
                        <a href={`/tenancies/${id}/reminder?reminderId=${rem.id}&format=pdf`} className="button secondary-btn">
                          {t("action.downloadPdf")}
                        </a>{" "}
                        <ActionButton action={deletePaymentReminder.bind(null, rem.id, id)} label={t("action.delete")} className="link-button" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
        </section>
      ) : null}

      <section className="card">
        <h2>{t("charges.title")}</h2>
        {charges.length === 0 ? (
          <p className="muted">{t("charges.emptyForTenancy")}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{t("field.month")}</th>
                <th>{t("field.component")}</th>
                <th>{t("field.dueDate")}</th>
                <th className="num">{t("field.amount")}</th>
                <th className="num">{t("field.open")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {charges.map((c) => (
                <tr key={c.id} className={c.cancelled ? "struck" : undefined}>
                  <td>{formatMonth(c.month, locale)}</td>
                  <td>{t(`rentComponent.${c.kind}`)}</td>
                  <td>{formatDate(c.dueDate, locale)}</td>
                  <td className="num">{money(c.amountCents)}</td>
                  <td className="num">{c.cancelled ? t("charges.cancelled") : money(c.openCents)}</td>
                  <td className="actions">
                    {!c.cancelled && c.openCents === c.amountCents ? <ActionButton action={cancelCharge.bind(null, c.id, id)} label={t("charges.cancel")} confirm={t("charges.cancelConfirm")} /> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>{t("payments.title")}</h2>
        {payments.length === 0 ? (
          <p className="muted">{t("payments.empty")}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{t("field.receivedOn")}</th>
                <th>{t("field.reference")}</th>
                <th className="num">{t("field.amount")}</th>
                <th className="num">{t("balance.credit")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className={p.reversed ? "struck" : undefined}>
                  <td>{formatDate(p.receivedOn, locale)}</td>
                  <td>{p.reference ?? (p.bankTransactionId ? t("payments.fromBank") : "–")}</td>
                  <td className="num">{money(p.amountCents)}</td>
                  <td className="num">{money(p.unallocatedCents)}</td>
                  <td className="actions">
                    {p.reversed ? (
                      t("payments.reversed")
                    ) : (
                      <details>
                        <summary>{t("payments.reverse")}</summary>
                        <Form action={reversePayment.bind(null, p.id, id)} submit={t("payments.reverse")} className="form compact">
                          <Field label={t("field.bookingDate")}>
                            <input name="bookingDate" type="date" required defaultValue={today()} />
                          </Field>
                        </Form>
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <h3>{t("payments.new")}</h3>
        <p className="muted">{t("payments.newHint")}</p>
        <Form action={recordPayment.bind(null, id)} submit={t("payments.record")} className="form inline">
          <Field label={t("field.receivedOn")}>
            <input name="receivedOn" type="date" required defaultValue={today()} />
          </Field>
          <Field label={t("field.amount")}>
            <input name="amountCents" inputMode="decimal" required />
          </Field>
          <Field label={t("field.reference")}>
            <input name="reference" maxLength={500} />
          </Field>
          {openCharges.length > 0 ? (
            <fieldset className="field wide" data-field="allocations">
              <legend className="field-label">{t("payments.chooseCharges")}</legend>
              <div className="checks">
                {openCharges.map((c) => (
                  <label key={c.id} className="check">
                    <input type="checkbox" name="chargeIds" value={c.id} /> {t(`rentComponent.${c.kind}`)} {formatMonth(c.month, locale)} ({money(c.openCents)})
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
        </Form>
        {refunds.length > 0 ? (
          <>
            <h3>{t("credit.refunds")}</h3>
            <table>
              <tbody>
                {refunds.map((r) => (
                  <tr key={r.id} className={r.reversed ? "struck" : undefined}>
                    <td>{formatDate(r.paidOn, locale)}</td>
                    <td>{t(`refundReason.${r.reason}`)}</td>
                    <td className="num">{money(r.amountCents)}</td>
                    <td className="actions">
                      {r.reversed ? (
                        t("payments.reversed")
                      ) : (
                        <details>
                          <summary>{t("payments.reverse")}</summary>
                          <Form action={reverseRefund.bind(null, r.id, id)} submit={t("payments.reverse")} className="form compact">
                            <Field label={t("field.bookingDate")}>
                              <input name="bookingDate" type="date" required defaultValue={today()} />
                            </Field>
                          </Form>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
      </section>

      <section className="card">
        <h2>{t("documents.title")}</h2>
        <Documents documents={documents} target={{ tenancyId: id, path: `/tenancies/${id}` }} kinds={["contract", "correspondence", "other"]} locale={locale} t={t} />
      </section>

      <div className="columns">
        <details className="card">
          <summary>{t("tenancies.changeRent")}</summary>
          <p className="muted small">{t("tenancies.changeRentHint")}</p>
          <Form action={changeRent.bind(null, id)} submit={t("action.save")}>
            <Field label={t("field.rentChangeMode")}>
              <select name="mode" defaultValue="correction">
                {RENT_CHANGE_MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`rentChangeMode.${m}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("field.component")}>
              <select name="kind">
                {RENT_COMPONENT_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`rentComponent.${kind}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("field.newAmount")}>
              <input name="amountCents" inputMode="decimal" required />
            </Field>
            <Field label={t("field.validFrom")}>
              <input name="validFrom" type="date" required />
            </Field>
          </Form>
        </details>
        {tenancy.rentType === "indexed" ? (
          <details className="card">
            <summary>{t("tenancies.indexedRent")}</summary>
            <p className="muted small">{t("tenancies.indexedRentHint")}</p>
            <Form action={setIndexBase.bind(null, id)} submit={t("action.save")} resetOnSuccess={false}>
              <Field label={t("field.indexBaseCpi")}>
                <input name="baseCpi" inputMode="decimal" required defaultValue={tenancy.indexBaseCpi ?? ""} placeholder="118.4" />
              </Field>
              <Field label={t("field.indexBaseDate")}>
                <input name="baseDate" type="date" required defaultValue={tenancy.indexBaseDate ?? tenancy.startDate} />
              </Field>
            </Form>
            {tenancy.indexBaseCpi ? (
              <Form action={applyIndexedRent.bind(null, id)} submit={t("tenancies.applyIndexAdjustment")}>
                <Field label={t("field.currentCpi")}>
                  <input name="currentCpi" inputMode="decimal" required placeholder="121.0" />
                </Field>
                <Field label={t("field.validFrom")}>
                  <input name="effectiveDate" type="date" required defaultValue={today()} />
                </Field>
              </Form>
            ) : null}
          </details>
        ) : null}
        <details className="card">
          <summary>{t("tenancies.deposit")}</summary>
          <p className="muted small">{t("tenancies.depositHint")}</p>
          <Form action={setDeposit.bind(null, id)} submit={t("action.save")} resetOnSuccess={false}>
            <Field label={t("field.deposit")}>
              <input name="depositCents" inputMode="decimal" defaultValue={tenancy.depositCents === null ? "" : moneyInput(tenancy.depositCents, locale)} />
            </Field>
            <Field label={t("field.depositHeld")}>
              <input name="depositHeld" maxLength={200} defaultValue={tenancy.depositHeld ?? ""} />
            </Field>
          </Form>
          <h3>{t("tenancies.depositInterest")}</h3>
          {depositInterest.length > 0 ? (
            <ul className="document-list">
              {depositInterest.map((di) => (
                <li key={di.id} className={di.reversed ? "struck" : undefined}>
                  <span>{formatDate(di.creditedOn, locale)}</span>
                  <strong>{money(di.amountCents)}</strong>
                  {di.note ? <span className="muted small">{di.note}</span> : null}
                  {di.reversed ? <span className="muted small">{t("payments.reversed")}</span> : (
                    <details>
                      <summary>{t("payments.reverse")}</summary>
                      <Form action={reverseDepositInterest.bind(null, di.id, id)} submit={t("payments.reverse")} className="form compact">
                        <Field label={t("field.bookingDate")}>
                          <input name="bookingDate" type="date" required defaultValue={today()} />
                        </Field>
                      </Form>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          <Form action={recordDepositInterest.bind(null, id)} submit={t("tenancies.recordInterest")}>
            <Field label={t("field.creditedOn")}>
              <input name="creditedOn" type="date" required defaultValue={today()} />
            </Field>
            <Field label={t("field.interestAmount")}>
              <input name="amountCents" inputMode="decimal" required />
            </Field>
            <Field label={t("field.description")}>
              <input name="note" maxLength={200} />
            </Field>
          </Form>
        </details>
        <details className="card">
          <summary>{t("field.proration")}</summary>
          <p className="muted small">{t("tenancies.prorationChangeHint")}</p>
          <Form action={setProration.bind(null, id)} submit={t("action.save")} resetOnSuccess={false}>
            <Field label={t("field.proration")}>
              <select name="proration" defaultValue={tenancy.proration}>
                {PRORATION_METHODS.map((method) => (
                  <option key={method} value={method}>
                    {t(`proration.${method}`)}
                  </option>
                ))}
              </select>
            </Field>
          </Form>
        </details>
        <details className="card">
          <summary>{t("tenancies.occupants")}</summary>
          <p className="muted small">{t("tenancies.occupantsHint")}</p>
          <Form action={setOccupants.bind(null, id)} submit={t("action.save")}>
            <Field label={t("field.occupants")}>
              <input name="persons" type="number" min={0} max={99} required defaultValue={tenancy.occupants ?? undefined} />
            </Field>
            <Field label={t("field.validFrom")}>
              <input name="validFrom" type="date" required defaultValue={tenancy.startDate > today() ? tenancy.startDate : today()} />
            </Field>
          </Form>
        </details>
        <details className="card">
          <summary>{t("tenancies.end")}</summary>
          <Form action={endTenancy.bind(null, id)} submit={t("tenancies.end")}>
            <Field label={t("field.lastDay")}>
              <input name="endDate" type="date" required defaultValue={tenancy.endDate ?? undefined} />
            </Field>
          </Form>
        </details>
      </div>
      {charges.length === 0 && payments.length === 0 && documents.length === 0 && depositInterest.length === 0 && refunds.length === 0 ? (
        <section className="card">
          <p className="muted">{t("tenancies.deleteHint")}</p>
          <ActionButton action={deleteTenancy.bind(null, id)} label={t("tenancies.delete")} confirm={t("tenancies.deleteConfirm")} />
        </section>
      ) : null}
    </>
  );
}
