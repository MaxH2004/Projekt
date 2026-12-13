import { ERROR_CODES, type ErrorCode, type OAuthProvidersResponse } from "@hv/contracts";
import Link from "next/link";
import { Field } from "../../../components/field";
import { Form } from "../../../components/form";
import { OAuthButtons } from "../../../components/oauth-buttons";
import { apiRequest } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { login } from "../../actions/auth";

async function loadOAuthProviders() {
  try {
    const res = await apiRequest("GET", "/auth/oauth/providers");
    if (!res.ok) return [];
    return ((await res.json()) as OAuthProvidersResponse).providers;
  } catch {
    return [];
  }
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ oauthError?: string }> }) {
  const [{ t }, providers, query] = await Promise.all([getTranslate(), loadOAuthProviders(), searchParams]);
  const oauthError =
    query.oauthError && (ERROR_CODES as readonly string[]).includes(query.oauthError) ? (query.oauthError as ErrorCode) : null;

  return (
    <section className="card narrow">
      <h1>{t("login.title")}</h1>
      {oauthError ? (
        <p className="error" role="alert">
          {t(`error.${oauthError}`)}
        </p>
      ) : null}
      <OAuthButtons
        providers={providers}
        dividerLabel={t("oauth.or")}
        labels={{
          google: t("oauth.continueWith", { provider: t("oauth.provider.google") }),
          apple: t("oauth.continueWith", { provider: t("oauth.provider.apple") }),
          microsoft: t("oauth.continueWith", { provider: t("oauth.provider.microsoft") }),
        }}
      />
      <Form action={login} submit={t("login.submit")}>
        <Field label={t("field.email")}>
          <input name="email" type="email" autoComplete="username" required />
        </Field>
        <Field label={t("field.password")}>
          <input name="password" type="password" autoComplete="current-password" required />
        </Field>
        <Field label={t("field.totpCode")} hint={t("login.totpHint")}>
          <input name="totpCode" autoComplete="one-time-code" maxLength={24} data-field="totpCode recoveryCode" />
        </Field>
      </Form>
      <p className="muted">
        {t("login.noAccount")} <Link href="/register">{t("register.title")}</Link>
      </p>
    </section>
  );
}
