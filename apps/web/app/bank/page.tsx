import Link from "next/link";
import type { BankAccount } from "@hv/contracts";
import { apiGet } from "../../lib/api";
import { getTranslate } from "../../lib/locale";
import { param, type SearchParams } from "../../lib/page";
import { createBankAccount, importStatement } from "../actions/finance";
import { ErrorBanner } from "../_components/error-banner";

export default async function BankPage({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await getTranslate();
  const sp = await searchParams;
  const accounts = await apiGet<BankAccount[]>("/bank-accounts");
  return (
    <main>
      <h1>{t("nav.bankAccounts")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      {accounts.length === 0 ? <p className="muted">{t("bank.empty")}</p> : null}
      {accounts.map((account) => (
        <section key={account.id} className="card">
          <h2>
            {account.name} <span className="muted mono">{account.iban.replace(/(.{4})/g, "$1 ").trim()}</span>
          </h2>
          <form action={importStatement} className="row">
            <input type="hidden" name="bankAccountId" value={account.id} />
            <label>
              {t("bank.statementFile")}
              <input name="file" type="file" accept=".xml,application/xml,text/xml" required />
            </label>
            <button type="submit">{t("bank.import")}</button>
          </form>
          <p>
            <Link href={`/bank/transactions?bankAccountId=${account.id}`}>{t("nav.transactions")}</Link>
          </p>
        </section>
      ))}
      <p className="muted">{t("bank.importHint")}</p>
      <h2>{t("bank.new")}</h2>
      <form action={createBankAccount} className="row">
        <label>
          {t("field.name")}
          <input name="name" required />
        </label>
        <label>
          {t("field.iban")}
          <input name="iban" required autoComplete="off" />
        </label>
        <button type="submit">{t("action.create")}</button>
      </form>
    </main>
  );
}
