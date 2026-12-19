import { ERROR_CODES, type ErrorCode, type OAuthProvidersResponse } from "@hv/contracts";
import Link from "next/link";
import { LoginForm } from "../../../components/login-form";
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
      <LoginForm
        action={login}
        labels={{
          email: t("field.email"),
          password: t("field.password"),
          totpCode: t("field.totpCode"),
          totpStepHint: t("login.totpStepHint"),
          submit: t("login.submit"),
          verify: t("login.verify"),
          back: t("login.back"),
        }}
      />
      <p className="muted">
        <Link href="/forgot-password">{t("passwordReset.forgotLink")}</Link>
      </p>
      <p className="muted">
        {t("login.noAccount")} <Link href="/register">{t("register.title")}</Link>
      </p>
    </section>
  );
}
