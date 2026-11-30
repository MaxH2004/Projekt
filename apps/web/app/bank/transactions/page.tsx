import Link from "next/link";
import { RENT_COMPONENT_KINDS, type BankTransactionView, type LedgerAccount } from "@hv/contracts";
import { apiGet } from "../../../lib/api";
import { loadDirectory } from "../../../lib/directory";
import { getTranslate } from "../../../lib/locale";
import type { MessageKey } from "../../../lib/messages";
import { formatCents, formatDate } from "../../../lib/money";
import { param, type SearchParams } from "../../../lib/page";
import { assignTransaction, postTransaction, undoAssignment } from "../../actions/finance";
import { ErrorBanner } from "../../_components/error-banner";

export default async function TransactionsPage({ searchParams }: { searchParams: SearchParams }) {
  const { locale, t } = await getTranslate();
  const sp = await searchParams;
  const status = param(sp, "status") === "assigned" ? "assigned" : param(sp, "status") === "all" ? "all" : "unassigned";
  const bankAccountId = param(sp, "bankAccountId");
  const query = new URLSearchParams();
  if (status !== "all") query.set("status", status);
  if (bankAccountId) query.set("bankAccountId", bankAccountId);
  const back = `/bank/transactions?${new URLSearchParams({ status, ...(bankAccountId ? { bankAccountId } : {}) }).toString()}`;

  const [transactions, accounts, dir] = await Promise.all([
    apiGet<BankTransactionView[]>(`/bank-transactions?${query.toString()}`),
    apiGet<LedgerAccount[]>("/accounts"),
    loadDirectory(),
  ]);
  // Bank and tenant credit are booked by the application only.
  const postable = accounts.filter((a) => a.code !== "180000" && a.code !== "350000");
  const imported = param(sp, "imported");

  return (
    <main>
      <h1>{t("nav.transactions")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {imported !== undefined ? (
        <p role="status" className="ok">
          {t("bank.imported", { imported, skipped: param(sp, "skipped") ?? "0" })}
        </p>
      ) : null}
      <nav className="tabs">
        {(["unassigned", "assigned", "all"] as const).map((s) => (
          <Link key={s} href={`/bank/transactions?status=${s}${bankAccountId ? `&bankAccountId=${bankAccountId}` : ""}`} aria-current={s === status ? "page" : undefined}>
            {t(`transactions.${s}` as MessageKey)}
          </Link>
        ))}
      </nav>
      {transactions.length === 0 ? <p className="muted">{t("transactions.empty")}</p> : null}
      {transactions.map((tx) => (
        <section key={tx.id} className="card">
          <div className="tx-head">
            <span>{formatDate(tx.bookingDate, locale)}</span>
            <span>{tx.counterpartyName ?? "–"}</span>
            <span className="muted">{tx.remittanceInfo}</span>
            <strong className={tx.amountCents < 0 ? "num neg" : "num"}>{formatCents(tx.amountCents, locale)}</strong>
          </div>
          {tx.assignment ? (
            <form action={undoAssignment} className="row">
              <input type="hidden" name="assignmentId" value={tx.assignment.id} />
              <input type="hidden" name="back" value={back} />
              <span>
                {tx.assignment.tenancyId
                  ? `${tx.amountCents < 0 ? t("transactions.refundTo") : t("transactions.paymentOf")} ${labelOf(dir, tx.assignment.tenancyId)}`
                  : `${t("transactions.postedTo")} ${tx.assignment.accountCode} ${accounts.find((a) => a.code === tx.assignment!.accountCode)?.name ?? ""}`}
              </span>
              <button type="submit">{t("transactions.undo")}</button>
            </form>
          ) : (
            <div className="split">
              <form action={assignTransaction} className="stack">
                <input type="hidden" name="transactionId" value={tx.id} />
                <input type="hidden" name="back" value={back} />
                <label>
                  {tx.amountCents > 0 ? t("transactions.assignPayment") : t("transactions.assignRefund")}
                  <select name="tenancyId" defaultValue={tx.suggestedTenancyId ?? ""} required>
                    <option value="" disabled>
                      {t("transactions.chooseTenancy")}
                    </option>
                    {dir.tenancies.map((tenancy) => (
                      <option key={tenancy.id} value={tenancy.id}>
                        {dir.tenancyLabel(tenancy)}
                        {tenancy.id === tx.suggestedTenancyId ? ` (${t("transactions.suggested")})` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {tx.amountCents > 0 ? (
                  <details>
                    <summary>{t("transactions.designation")}</summary>
                    <p className="muted">{t("transactions.designationHint")}</p>
                    <div className="row">
                      <label>
                        {t("field.month")}
                        <input name="designationMonth" type="month" />
                      </label>
                      <label>
                        {t("field.component")}
                        <select name="designationKind">
                          {RENT_COMPONENT_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                              {t(`rent.${kind}` as MessageKey)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {t("field.amount")}
                        <input name="designationAmount" inputMode="decimal" />
                      </label>
                    </div>
                  </details>
                ) : null}
                <button type="submit">{t("transactions.assign")}</button>
              </form>
              <form action={postTransaction} className="stack">
                <input type="hidden" name="transactionId" value={tx.id} />
                <input type="hidden" name="back" value={back} />
                <label>
                  {t("transactions.postToAccount")}
                  <select name="accountCode" required defaultValue="">
                    <option value="" disabled>
                      {t("transactions.chooseAccount")}
                    </option>
                    {postable.map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.code} {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("field.property")}
                  <select name="propertyId" defaultValue="">
                    <option value="">–</option>
                    {dir.properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit">{t("transactions.post")}</button>
              </form>
            </div>
          )}
        </section>
      ))}
    </main>
  );
}

function labelOf(dir: Awaited<ReturnType<typeof loadDirectory>>, tenancyId: string): string {
  const tenancy = dir.tenancies.find((x) => x.id === tenancyId);
  return tenancy ? dir.tenancyLabel(tenancy) : tenancyId;
}
