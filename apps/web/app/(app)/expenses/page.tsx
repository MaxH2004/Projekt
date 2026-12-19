import { OPERATING_COST_CATEGORY_KEYS, type Account, type DepreciationEntry, type DocumentInfo, type Expense, type LoanRepaymentEntry } from "@hv/contracts";
import { Documents } from "../../../components/documents";
import { ExpenseLines } from "../../../components/expense-lines";
import { Field } from "../../../components/field";
import { ActionButton, Form } from "../../../components/form";
import { ReceiptExtractor } from "../../../components/receipt-extractor";
import { apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { accountName } from "../../../lib/messages";
import { formatDate, formatMoney, today } from "../../../lib/money";
import { loadPortfolio } from "../../../lib/portfolio";
import { attachReceipt, deleteDocument, extractReceipt, uploadDocument } from "../../actions/documents";
import { recordDepreciation, recordExpense, recordLoanRepayment, reverseDepreciation, reverseExpense, reverseLoanRepayment } from "../../actions/finance";

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const { locale, t } = await getTranslate();
  const requested = (await searchParams).year;
  const parsedYear = requested && /^\d{4}$/.test(requested) ? Number(requested) : NaN;
  const year = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100 ? String(parsedYear) : today().slice(0, 4);
  const [portfolio, accounts, expenses, receipts, inbox, depreciations, loanRepayments] = await Promise.all([
    loadPortfolio(),
    apiGet<Account[]>("/accounts"),
    apiGet<Expense[]>(`/expenses?from=${year}-01-01&to=${year}-12-31`),
    apiGet<DocumentInfo[]>("/documents?receipts=true"),
    apiGet<DocumentInfo[]>("/documents?inbox=true"),
    apiGet<DepreciationEntry[]>(`/depreciation?from=${year}-01-01&to=${year}-12-31`),
    apiGet<LoanRepaymentEntry[]>(`/loan-repayments?from=${year}-01-01&to=${year}-12-31`),
  ]);
  const accountByCode = new Map(accounts.map((a) => [a.code, a]));
  const property = (id: string) => portfolio.properties.find((p) => p.id === id)?.name ?? "–";
  const total = expenses.filter((e) => !e.reversed).reduce((s, e) => s + e.amountCents, 0);

  return (
    <>
      <h1>{t("expenses.title")}</h1>
      <section className="card">
        <h2>{t("expenses.new")}</h2>
        {portfolio.properties.length === 0 ? (
          <p className="muted">{t("expenses.needsProperty")}</p>
        ) : (
          <Form action={recordExpense} submit={t("action.save")} className="form inline">
            <Field label={t("field.paidOn")}>
              <input name="paidOn" type="date" required defaultValue={today()} />
            </Field>
            <Field label={t("field.paidFrom")}>
              <select name="paidFrom" defaultValue="bank">
                <option value="bank">{t("paidFrom.bank")}</option>
                <option value="private">{t("paidFrom.private")}</option>
              </select>
            </Field>
            <Field label={t("field.vendor")}>
              <input name="vendor" maxLength={200} />
            </Field>
            <Field label={t("field.description")}>
              <input name="description" maxLength={500} />
            </Field>
            <ExpenseLines
              accounts={accounts.filter((a) => a.forExpenses).map((a) => ({ value: a.code, label: `${a.code} ${accountName(t, a)}` }))}
              properties={portfolio.properties.map((p) => ({ value: p.id, label: p.name }))}
              categories={[{ value: "", label: t("category.none") }, ...OPERATING_COST_CATEGORY_KEYS.map((c) => ({ value: c, label: t(`category.${c}`) }))]}
              labels={{
                account: t("field.account"),
                property: t("field.property"),
                amount: t("field.amount"),
                category: t("field.operatingCostCategory"),
                section35aHousehold: t("field.section35aHousehold"),
                section35aCraftsman: t("field.section35aCraftsman"),
                chooseAccount: t("expenses.chooseAccount"),
                add: t("expenses.addLine"),
                remove: t("expenses.removeLine"),
                // Filled per line in the browser.
                line: t("expenses.line", { number: "{number}" }),
              }}
            />
            <Field label={t("documents.receipt")} hint={t("documents.fileHint")}>
              <input name="receipt" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" />
            </Field>
            {inbox.length > 0 ? (
              <Field label={t("expenses.inboxSelect")}>
                <select name="inboxDocumentId" defaultValue="">
                  <option value="">–</option>
                  {inbox.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fileName} ({formatDate(d.uploadedAt.slice(0, 10), locale)})
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </Form>
        )}
      </section>

      <section className="card">
        <h2>{t("expenses.inbox", { count: inbox.length })}</h2>
        <p className="muted small">{t("expenses.inboxHint")}</p>
        <Form action={uploadDocument.bind(null, { path: "/expenses" })} submit={t("expenses.inboxUpload")} className="form inline">
          <Field label={t("documents.file")} hint={t("documents.fileHint")}>
            <input name="file" type="file" required accept="application/pdf,image/jpeg,image/png,image/webp" />
          </Field>
          <input type="hidden" name="kind" value="receipt" />
        </Form>
        {inbox.length === 0 ? (
          <p className="muted">{t("expenses.inboxEmpty")}</p>
        ) : (
          <ul className="document-list">
            {inbox.map((d) => (
              <li key={d.id}>
                <a href={`/documents/${d.id}`}>{d.fileName}</a>
                <span className="muted small">{formatDate(d.uploadedAt.slice(0, 10), locale)}</span>
                {expenses.some((e) => !e.reversed) ? (
                  <Form action={attachReceipt.bind(null, d.id, "/expenses")} submit={t("expenses.inboxAttach")} className="form inline">
                    <Field label={t("expenses.inboxTarget")}>
                      <select name="expenseId" required defaultValue="">
                        <option value="" disabled>
                          {t("expenses.inboxChooseExpense")}
                        </option>
                        {expenses
                          .filter((e) => !e.reversed)
                          .map((e) => (
                            <option key={e.id} value={e.id}>
                              {formatDate(e.paidOn, locale)} · {e.vendor ?? "–"} · {formatMoney(e.amountCents, locale)}
                            </option>
                          ))}
                      </select>
                    </Field>
                  </Form>
                ) : null}
                {portfolio.properties.length > 0 ? (
                  <ReceiptExtractor
                    documentId={d.id}
                    locale={locale}
                    extractAction={extractReceipt.bind(null, d.id)}
                    recordAction={recordExpense}
                    accounts={accounts.filter((a) => a.forExpenses).map((a) => ({ value: a.code, label: `${a.code} ${accountName(t, a)}` }))}
                    properties={portfolio.properties.map((p) => ({ value: p.id, label: p.name }))}
                    categories={[{ value: "", label: t("category.none") }, ...OPERATING_COST_CATEGORY_KEYS.map((c) => ({ value: c, label: t(`category.${c}`) }))]}
                    defaultDate={today()}
                    labels={{
                      extract: t("expenses.extract"),
                      extracting: t("expenses.extracting"),
                      confirmTitle: t("expenses.extractConfirmTitle"),
                      confirmHint: t("expenses.extractConfirmHint"),
                      confirmSubmit: t("expenses.extractConfirmSubmit"),
                      paidOn: t("field.paidOn"),
                      paidFrom: t("field.paidFrom"),
                      bank: t("paidFrom.bank"),
                      private: t("paidFrom.private"),
                      vendor: t("field.vendor"),
                      description: t("field.description"),
                      account: t("field.account"),
                      property: t("field.property"),
                      amount: t("field.amount"),
                      category: t("field.operatingCostCategory"),
                      chooseAccount: t("expenses.chooseAccount"),
                      costHint: t("expenses.extractCostHint"),
                    }}
                  />
                ) : null}
                <ActionButton action={deleteDocument.bind(null, d.id, "/expenses")} label={t("action.delete")} className="link-button" confirm={t("documents.deleteConfirm")} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <div className="card-head">
          <h2>
            {t("expenses.list", { year })} <span className="muted">{formatMoney(total, locale)}</span>
          </h2>
          <form className="year-picker">
            <input name="year" type="number" min={2000} max={2100} defaultValue={year} aria-label={t("field.year")} />
            <button type="submit" className="secondary">
              {t("action.show")}
            </button>
          </form>
        </div>
        {expenses.length === 0 ? (
          <p className="muted">{t("expenses.empty")}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{t("field.paidOn")}</th>
                <th>{t("field.vendor")}</th>
                <th>{t("field.account")}</th>
                <th>{t("field.property")}</th>
                <th className="num">{t("field.amount")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {expenses.map((e) => (
                <tr key={e.id} className={e.reversed ? "struck" : undefined}>
                  <td>{formatDate(e.paidOn, locale)}</td>
                  <td>
                    {e.vendor ?? "–"}
                    {e.description ? <div className="muted small">{e.description}</div> : null}
                  </td>
                  <td>
                    {e.lines.map((l, i) => {
                      const account = accountByCode.get(l.accountCode);
                      return (
                        <div key={i}>
                          {account ? accountName(t, account) : l.accountCode}
                          {l.operatingCostCategory ? <span className="badge">{t(`category.${l.operatingCostCategory}`)}</span> : null}
                          {l.section35aHouseholdCents > 0 ? (
                            <span className="badge">{t("expenses.section35aHouseholdTag", { amount: formatMoney(l.section35aHouseholdCents, locale) })}</span>
                          ) : null}
                          {l.section35aCraftsmanCents > 0 ? (
                            <span className="badge">{t("expenses.section35aCraftsmanTag", { amount: formatMoney(l.section35aCraftsmanCents, locale) })}</span>
                          ) : null}
                        </div>
                      );
                    })}
                  </td>
                  <td>
                    {e.lines.map((l, i) => (
                      <div key={i}>{property(l.propertyId)}</div>
                    ))}
                  </td>
                  <td className="num">{formatMoney(e.amountCents, locale)}</td>
                  <td className="actions">
                    <details className="receipts">
                      <summary>{t("documents.receipts", { count: receipts.filter((r) => r.expenseId === e.id).length })}</summary>
                      <Documents documents={receipts.filter((r) => r.expenseId === e.id)} target={{ expenseId: e.id, path: "/expenses" }} kinds={["receipt"]} locale={locale} t={t} readOnly={e.reversed} />
                    </details>
                    {e.reversed ? (
                      t("expenses.reversed")
                    ) : (
                      <details>
                        <summary>{t("expenses.reverse")}</summary>
                        <Form action={reverseExpense.bind(null, e.id)} submit={t("expenses.reverse")} className="form compact">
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
      </section>

      <div className="columns">
        <section className="card">
          <h2>{t("expenses.loanTitle")}</h2>
          <p className="muted small">{t("expenses.loanHint")}</p>
          {portfolio.properties.length > 0 ? (
            <Form action={recordLoanRepayment} submit={t("action.save")} className="form inline">
              <Field label={t("field.property")}>
                <select name="propertyId" required>
                  {portfolio.properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("field.paidOn")}>
                <input name="paidOn" type="date" required defaultValue={today()} />
              </Field>
              <Field label={t("field.paidFrom")}>
                <select name="paidFrom" defaultValue="bank">
                  <option value="bank">{t("paidFrom.bank")}</option>
                  <option value="private">{t("paidFrom.private")}</option>
                </select>
              </Field>
              <Field label={t("field.interest")}>
                <input name="interest" inputMode="decimal" placeholder="0,00" data-field="interestCents" />
              </Field>
              <Field label={t("field.principal")}>
                <input name="principal" inputMode="decimal" placeholder="0,00" data-field="principalCents" />
              </Field>
            </Form>
          ) : null}
          {loanRepayments.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>{t("field.paidOn")}</th>
                  <th>{t("field.property")}</th>
                  <th className="num">{t("field.interest")}</th>
                  <th className="num">{t("field.principal")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {loanRepayments.map((lr) => (
                  <tr key={lr.id} className={lr.reversed ? "struck" : undefined}>
                    <td>{formatDate(lr.paidOn, locale)}</td>
                    <td>{property(lr.propertyId)}</td>
                    <td className="num">{formatMoney(lr.interestCents, locale)}</td>
                    <td className="num">{formatMoney(lr.principalCents, locale)}</td>
                    <td className="actions">
                      {lr.reversed ? (
                        t("expenses.reversed")
                      ) : (
                        <details>
                          <summary>{t("expenses.reverse")}</summary>
                          <Form action={reverseLoanRepayment.bind(null, lr.id)} submit={t("expenses.reverse")} className="form compact">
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
          ) : null}
        </section>

        <section className="card">
          <h2>{t("expenses.depreciationTitle")}</h2>
          <p className="muted small">{t("expenses.depreciationHint")}</p>
          {portfolio.properties.length > 0 ? (
            <Form action={recordDepreciation} submit={t("action.save")} className="form inline">
              <Field label={t("field.property")}>
                <select name="propertyId" required>
                  {portfolio.properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("field.bookingDate")}>
                <input name="bookingDate" type="date" required defaultValue={`${year}-12-31`} />
              </Field>
              <Field label={t("field.amount")}>
                <input name="amount" inputMode="decimal" required placeholder="0,00" data-field="amountCents" />
              </Field>
            </Form>
          ) : null}
          {depreciations.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>{t("field.bookingDate")}</th>
                  <th>{t("field.property")}</th>
                  <th className="num">{t("field.amount")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {depreciations.map((dep) => (
                  <tr key={dep.id} className={dep.reversed ? "struck" : undefined}>
                    <td>{formatDate(dep.bookingDate, locale)}</td>
                    <td>{property(dep.propertyId)}</td>
                    <td className="num">{formatMoney(dep.amountCents, locale)}</td>
                    <td className="actions">
                      {dep.reversed ? (
                        t("expenses.reversed")
                      ) : (
                        <details>
                          <summary>{t("expenses.reverse")}</summary>
                          <Form action={reverseDepreciation.bind(null, dep.id)} submit={t("expenses.reverse")} className="form compact">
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
          ) : null}
        </section>
      </div>
    </>
  );
}
