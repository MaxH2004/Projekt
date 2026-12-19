import { PASSWORD_MIN_LENGTH, type OAuthProvidersResponse } from "@hv/contracts";
import Link from "next/link";
import { Field } from "../../../components/field";
import { Form } from "../../../components/form";
import { OAuthButtons } from "../../../components/oauth-buttons";
import { apiRequest } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { register } from "../../actions/auth";

async function loadOAuthProviders() {
  try {
    const res = await apiRequest("GET", "/auth/oauth/providers");
    if (!res.ok) return [];
    return ((await res.json()) as OAuthProvidersResponse).providers;
  } catch {
    return [];
  }
}

export default async function RegisterPage() {
  const [{ t }, providers] = await Promise.all([getTranslate(), loadOAuthProviders()]);
  return (
    <section className="card narrow">
      <h1>{t("register.title")}</h1>
      <OAuthButtons
        providers={providers}
        dividerLabel={t("oauth.or")}
        labels={{
          google: t("oauth.continueWith", { provider: t("oauth.provider.google") }),
          apple: t("oauth.continueWith", { provider: t("oauth.provider.apple") }),
          microsoft: t("oauth.continueWith", { provider: t("oauth.provider.microsoft") }),
        }}
      />
      <Form action={register} submit={t("register.submit")} success={t("register.verificationSent")}>
        <Field label={t("field.organizationName")} hint={t("register.organizationHint")}>
          <input name="organizationName" required maxLength={200} />
        </Field>
        <Field label={t("field.email")}>
          <input name="email" type="email" autoComplete="username" required />
        </Field>
        <Field label={t("field.password")} hint={t("register.passwordHint", { min: PASSWORD_MIN_LENGTH })}>
          <input name="password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
        </Field>
      </Form>
      <p className="muted">
        {t("register.haveAccount")} <Link href="/login">{t("login.title")}</Link>
      </p>
    </section>
  );
}
