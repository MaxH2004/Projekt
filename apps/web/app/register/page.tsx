import Link from "next/link";
import { PASSWORD_MIN_LENGTH } from "@hv/contracts";
import { getTranslate } from "../../lib/locale";
import { param, type SearchParams } from "../../lib/page";
import { register } from "../actions/auth";
import { ErrorBanner } from "../_components/error-banner";

export default async function RegisterPage({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await getTranslate();
  const sp = await searchParams;
  return (
    <main className="narrow">
      <h1>{t("auth.registerTitle")}</h1>
      <ErrorBanner t={t} error={param(sp, "error")} fields={param(sp, "fields")} />
      <form action={register} className="stack">
        <label>
          {t("field.organizationName")}
          <input name="organizationName" required />
        </label>
        <label>
          {t("field.email")}
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          {t("field.password")}
          <input name="password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
          <small className="muted">{t("auth.passwordHint", { min: PASSWORD_MIN_LENGTH })}</small>
        </label>
        <button type="submit">{t("auth.register")}</button>
      </form>
      <p>
        <Link href="/login">{t("auth.toLogin")}</Link>
      </p>
    </main>
  );
}
