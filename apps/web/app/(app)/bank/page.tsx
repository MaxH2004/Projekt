import {
  formatIban,
  OPERATING_COST_CATEGORY_KEYS,
  type Account,
  type BankReconciliation,
  type BankTransactionView,
  type Settlement,
  type SettlementSummary,
} from "@hv/contracts";
import { StatTile } from "@hv/ui";
import { Field } from "../../../components/field";
import { ActionButton, Form } from "../../../components/form";
import { apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { formatDate, formatMoney } from "../../../lib/money";
import { accountName } from "../../../lib/messages";
import { loadPortfolio } from "../../../lib/portfolio";
import {
  bookTransaction,
  bookTransactionAsExpense,
  bookTransactionAsLoan,
  bookTransactionAsRefund,
  bookTransactionOther,
  importCsvStatement,
  importStatement,
  setTransactionIgnored,
} from "../../actions/finance";

export default async function BankPage() {
  const { locale, t } = await getTranslate();
  const [portfolio, all, accounts, reconciliation, allSettlements] = await Promise.all([
    loadPortfolio(),
    apiGet<BankTransactionView[]>("/bank-transactions"),
    apiGet<Account[]>("/accounts"),
    apiGet<BankReconciliation>("/bank-reconciliation"),
    apiGet<SettlementSummary[]>("/settlements"),
  ]);
  const open = all.filter((tx) => tx.status === "open");
  const ignored = all.filter((tx) => tx.status === "ignored");
  const expenseAccounts = accounts.filter((a) => a.forExpenses);
  const otherAccounts = accounts.filter((a) => !["180000", "120000", "622100"].includes(a.code));
  // Settlement credits not paid out yet, for outgoing transactions (excluding cancelled and superseded settlements).
  const settlements = allSettlements.filter((s) => !s.cancelled && !s.superseded);
  const details = await Promise.all(settlements.map((s) => apiGet<Settlement>(`/settlements/${s.id}`)));
  const settlementCredits = details.flatMap((d) => {
    const stmtByTenancy = new Map(d.result.statements.map((st) => [st.tenancyId, st.balanceCents]));
    const corrByTenancy = new Map(d.result.correction?.lines.map((l) => [l.tenancyId, l.deltaBalanceCents]) ?? []);
    const tenancyIds = [...new Set([...stmtByTenancy.keys(), ...corrByTenancy.keys()])];
    return tenancyIds
      .map((tenancyId) => ({ tenancyId, effective: corrByTenancy.get(tenancyId) ?? stmtByTenancy.get(tenancyId) ?? 0 }))
      .filter(({ tenancyId, effective }) => effective < 0 && !d.refundIds[tenancyId])
      .map(({ tenancyId, effective }) => ({ settlement: d, tenancyId, cents: -effective }));
  });

  return (
    <>
      <h1>{t("bank.title")}</h1>
      <section className="card">
        <h2>{t("bank.import")}</h2>
        <p className="muted">{t("bank.importHint")}</p>
        <Form action={importStatement} submit={t("bank.importSubmit")} className="form inline">
          <Field label={t("field.statementFile")}>
            <input name="file" type="file" accept=".xml,application/xml,text/xml" required data-field="content" />
          </Field>
        </Form>
        <details>
          <summary>{t("bank.importCsv")}</summary>
          <p className="muted small">{t("bank.importCsvHint")}</p>
          <Form action={importCsvStatement} submit={t("bank.importCsvSubmit")} className="form inline">
            <Field label={t("field.iban")}>
              <input name="iban" required maxLength={40} defaultValue={reconciliation.accounts[0]?.iban ?? ""} placeholder="DE89 3704 0044 0532 0130 00" />
            </Field>
            <Field label={t("bank.csvFile")}>
              <input name="file" type="file" accept=".csv,text/csv,text/plain" required data-field="content" />
            </Field>
            <Field label={t("bank.csvDelimiter")}>
              <select name="delimiter" defaultValue=";" data-field="mapping.delimiter">
                <option value=";">;</option>
                <option value=",">,</option>
                <option value={"\t"}>Tab</option>
              </select>
            </Field>
            <Field label={t("bank.csvDecimal")}>
              <select name="decimalSeparator" defaultValue="," data-field="mapping.decimalSeparator">
                <option value=",">1.234,56</option>
                <option value=".">1,234.56</option>
              </select>
            </Field>
            <Field label={t("bank.csvDateFormat")}>
              <select name="dateFormat" defaultValue="de" data-field="mapping.dateFormat">
                <option value="de">{t("bank.csvDateDe")}</option>
                <option value="iso">{t("bank.csvDateIso")}</option>
              </select>
            </Field>
            <Field label={t("bank.csvHasHeader")}>
              <select name="hasHeader" defaultValue="true" data-field="mapping.hasHeader">
                <option value="true">{t("common.yes")}</option>
                <option value="false">{t("common.no")}</option>
              </select>
            </Field>
            <Field label={t("bank.csvSkipRows")}>
              <input name="skipRows" type="number" min={0} max={50} defaultValue={0} className="narrow-input" data-field="mapping.skipRows" />
            </Field>
            <Field label={t("bank.csvColBookingDate")}>
              <input name="bookingDateCol" required defaultValue="Buchungstag" data-field="mapping.columns.bookingDate" />
            </Field>
            <Field label={t("bank.csvColAmount")}>
              <input name="amountCol" required defaultValue="Betrag" data-field="mapping.columns.amount" />
            </Field>
            <Field label={t("bank.csvColCounterparty")}>
              <input name="counterpartyNameCol" defaultValue="Auftraggeber/Empfänger" data-field="mapping.columns.counterpartyName" />
            </Field>
            <Field label={t("bank.csvColIban")}>
              <input name="counterpartyIbanCol" defaultValue="IBAN" data-field="mapping.columns.counterpartyIban" />
            </Field>
            <Field label={t("bank.csvColRemittance")}>
              <input name="remittanceCol" defaultValue="Verwendungszweck" data-field="mapping.columns.remittanceInfo" />
            </Field>
            <Field label={t("bank.csvColCreditDebit")}>
              <input name="creditDebitCol" data-field="mapping.columns.creditDebit" />
            </Field>
            <Field label={t("bank.csvColCurrency")}>
              <input name="currencyCol" defaultValue="Währung" data-field="mapping.columns.currency" />
            </Field>
          </Form>
        </details>
      </section>

      {reconciliation.accounts.length > 0 || reconciliation.ledgerBankBalanceCents !== 0 ? (
        <section className="card">
          <h2>{t("bank.reconciliation")}</h2>
          <p className="muted small">{t("bank.reconciliationHint")}</p>
          <div className="stats">
            <div className="stat">
              <StatTile label={t("bank.recLedger")} value={formatMoney(reconciliation.ledgerBankBalanceCents, locale)} />
            </div>
            <div className="stat">
              <StatTile
                label={t("bank.recImported")}
                value={formatMoney(reconciliation.importedTotalCents, locale)}
                hint={t("bank.recBookedCount", { count: reconciliation.bookedCount })}
              />
            </div>
            <div className={reconciliation.openCount > 0 ? "stat warn" : "stat ok"}>
              <StatTile
                label={t("bank.recOpen")}
                value={formatMoney(reconciliation.openImportedCents, locale)}
                hint={t("bank.recTxCount", { count: reconciliation.openCount })}
                tone={reconciliation.openCount > 0 ? "warn" : "ok"}
              />
            </div>
            <div className={reconciliation.differenceCents === 0 ? "stat ok" : "stat warn"}>
              <StatTile
                label={t("bank.recDifference")}
                value={formatMoney(reconciliation.differenceCents, locale)}
                hint={t("bank.recManual", { amount: formatMoney(reconciliation.manualLedgerBankCents, locale) })}
                tone={reconciliation.differenceCents === 0 ? "ok" : "warn"}
              />
            </div>
          </div>
          {reconciliation.accounts.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>{t("field.iban")}</th>
                  <th className="num">{t("bank.recImported")}</th>
                  <th className="num">{t("bank.recBooked")}</th>
                  <th className="num">{t("bank.recOpen")}</th>
                  <th className="num">{t("bank.recIgnored")}</th>
                  <th>{t("bank.recLastDate")}</th>
                </tr>
              </thead>
              <tbody>
                {reconciliation.accounts.map((acc) => (
                  <tr key={acc.iban}>
                    <td>{formatIban(acc.iban)}</td>
                    <td className="num">{formatMoney(acc.importedTotalCents, locale)}</td>
                    <td className="num">
                      {formatMoney(acc.bookedCents, locale)} <span className="muted small">({acc.bookedCount})</span>
                    </td>
                    <td className="num">
                      {formatMoney(acc.openCents, locale)} <span className="muted small">({acc.openCount})</span>
                    </td>
                    <td className="num">
                      {formatMoney(acc.ignoredCents, locale)} <span className="muted small">({acc.ignoredCount})</span>
                    </td>
                    <td>{acc.lastBookingDate ? formatDate(acc.lastBookingDate, locale) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
      ) : null}

      <section className="card">
        <h2>{t("bank.open", { count: open.length })}</h2>
        {open.length === 0 ? <p className="muted">{t("bank.noOpen")}</p> : null}
        <ul className="transactions">
          {open.map((tx) => (
            <li key={tx.id} className="transaction">
              <div className="transaction-head">
                <span>{formatDate(tx.bookingDate, locale)}</span>
                <strong>{tx.counterpartyName ?? "–"}</strong>
                <span className="muted">{tx.remittanceInfo}</span>
                <span className={tx.amountCents > 0 ? "amount in" : "amount out"}>{formatMoney(tx.amountCents, locale)}</span>
              </div>
              {tx.amountCents > 0 ? (
                <Form action={bookTransaction.bind(null, tx.id)} submit={t("bank.bookPayment")} className="form inline">
                  <Field label={t("field.tenancy")} wide>
                    <select name="tenancyId" required defaultValue={tx.suggestions[0]?.tenancyId ?? ""}>
                      <option value="" disabled>
                        {t("bank.chooseTenancy")}
                      </option>
                      {tx.suggestions.length > 0 ? (
                        <optgroup label={t("bank.suggested")}>
                          {tx.suggestions.map((s) => (
                            <option key={s.tenancyId} value={s.tenancyId}>
                              {portfolio.tenancyLabel(s.tenancyId)} ({s.reasons.map((r) => t(`match.${r}`)).join(", ")})
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      <optgroup label={t("bank.allTenancies")}>
                        {portfolio.tenancies.map((tn) => (
                          <option key={tn.id} value={tn.id}>
                            {portfolio.tenancyLabel(tn.id)}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </Field>
                </Form>
              ) : (
                <Form action={bookTransactionAsExpense.bind(null, tx.id, -tx.amountCents)} submit={t("bank.bookExpense")} className="form inline">
                  <Field label={t("field.account")}>
                    <select name="accountCode" required data-field="lines.0.accountCode" defaultValue="">
                      <option value="" disabled>
                        {t("expenses.chooseAccount")}
                      </option>
                      {expenseAccounts.map((a) => (
                        <option key={a.code} value={a.code}>
                          {a.code} {accountName(t, a)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("field.property")}>
                    <select name="propertyId" required data-field="lines.0.propertyId">
                      {portfolio.properties.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("field.operatingCostCategory")}>
                    <select name="operatingCostCategory" defaultValue="">
                      <option value="">{t("category.none")}</option>
                      {OPERATING_COST_CATEGORY_KEYS.map((c) => (
                        <option key={c} value={c}>
                          {t(`category.${c}`)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("field.description")}>
                    <input name="description" maxLength={500} />
                  </Field>
                </Form>
              )}
              {tx.amountCents < 0 ? (
                <details>
                  <summary>{t("bank.bookRefund")}</summary>
                  <Form action={bookTransactionAsRefund.bind(null, tx.id)} submit={t("bank.bookRefund")} className="form inline">
                    <Field label={t("bank.refundTo")} wide>
                      <select name="refund" required defaultValue="" data-field="amountCents settlementId tenancyId">
                        <option value="" disabled>
                          {t("bank.chooseTenancy")}
                        </option>
                        {settlementCredits.length > 0 ? (
                          <optgroup label={t("refundReason.settlement")}>
                            {settlementCredits.map((c) => (
                              <option key={`${c.settlement.id}:${c.tenancyId}`} value={`settlement:${c.settlement.id}:${c.tenancyId}`}>
                                {portfolio.tenancyLabel(c.tenancyId)} · {formatDate(c.settlement.from, locale)} – {formatDate(c.settlement.to, locale)} ({formatMoney(c.cents, locale)})
                              </option>
                            ))}
                          </optgroup>
                        ) : null}
                        <optgroup label={t("refundReason.overpayment")}>
                          {portfolio.tenancies.map((tn) => (
                            <option key={tn.id} value={`overpayment:${tn.id}`}>
                              {portfolio.tenancyLabel(tn.id)}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </Field>
                  </Form>
                </details>
              ) : null}
              {tx.amountCents < 0 && portfolio.properties.length > 0 ? (
                <details>
                  <summary>{t("bank.bookLoan")}</summary>
                  <p className="muted small">{t("bank.bookLoanHint")}</p>
                  <Form action={bookTransactionAsLoan.bind(null, tx.id)} submit={t("bank.bookLoan")} className="form inline">
                    <Field label={t("field.property")}>
                      <select name="propertyId" required>
                        {portfolio.properties.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t("field.interest")}>
                      <input name="interest" inputMode="decimal" placeholder="0,00" data-field="interestCents" />
                    </Field>
                    <Field label={t("field.principal")}>
                      <input name="principal" inputMode="decimal" placeholder="0,00" data-field="principalCents" />
                    </Field>
                    <Field label={t("field.description")}>
                      <input name="description" maxLength={500} />
                    </Field>
                  </Form>
                </details>
              ) : null}
              <details>
                <summary>{t("bank.bookOther")}</summary>
                <p className="muted small">{t("bank.bookOtherHint")}</p>
                <Form action={bookTransactionOther.bind(null, tx.id)} submit={t("bank.bookOther")} className="form inline">
                  <Field label={t("field.account")}>
                    <select name="accountCode" required defaultValue="">
                      <option value="" disabled>
                        {t("expenses.chooseAccount")}
                      </option>
                      {otherAccounts.map((a) => (
                        <option key={a.code} value={a.code}>
                          {a.code} {accountName(t, a)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("field.property")}>
                    <select name="propertyId" defaultValue="">
                      <option value="">–</option>
                      {portfolio.properties.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("field.description")}>
                    <input name="description" maxLength={500} />
                  </Field>
                </Form>
              </details>
              <ActionButton action={setTransactionIgnored.bind(null, tx.id, true)} label={t("bank.ignore")} className="link-button" />
            </li>
          ))}
        </ul>
      </section>

      {ignored.length > 0 ? (
        <details className="card">
          <summary>{t("bank.ignored", { count: ignored.length })}</summary>
          <table>
            <tbody>
              {ignored.map((tx) => (
                <tr key={tx.id}>
                  <td>{formatDate(tx.bookingDate, locale)}</td>
                  <td>{tx.counterpartyName ?? "–"}</td>
                  <td className="num">{formatMoney(tx.amountCents, locale)}</td>
                  <td className="actions">
                    <ActionButton action={setTransactionIgnored.bind(null, tx.id, false)} label={t("bank.unignore")} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </>
  );
}
