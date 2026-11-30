import Link from "next/link";
import { getTranslate } from "../../lib/locale";
import { param, type SearchParams } from "../../lib/page";
import { login } from "../actions/auth";
import { ErrorBanner } from "../_components/error-banner";

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await getTranslate();
  const sp = await searchParams;
  return (
    <main className="narrow">
      <h1>{t("auth.loginTitle")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      <form action={login} className="stack">
        <label>
          {t("field.email")}
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          {t("field.password")}
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <label>
          {t("field.totpCode")}
          <input name="totpCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" />
          <small className="muted">{t("auth.totpHint")}</small>
        </label>
        <button type="submit">{t("auth.login")}</button>
      </form>
      <p>
        <Link href="/register">{t("auth.toRegister")}</Link>
      </p>
    </main>
  );
}
