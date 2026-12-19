import { PASSWORD_MIN_LENGTH } from "@hv/contracts";
import Link from "next/link";
import { Field } from "../../../components/field";
import { Form } from "../../../components/form";
import { getTranslate } from "../../../lib/locale";
import { confirmPasswordReset } from "../../actions/auth";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const [{ t }, query] = await Promise.all([getTranslate(), searchParams]);
  const token = query.token?.trim() ?? "";

  return (
    <section className="card narrow">
      <h1>{t("passwordReset.confirmTitle")}</h1>
      {token ? (
        <>
          <p className="muted">{t("passwordReset.confirmIntro")}</p>
          <Form action={confirmPasswordReset} submit={t("passwordReset.confirmSubmit")} success={t("passwordReset.confirmSuccess")}>
            <input type="hidden" name="token" value={token} />
            <Field label={t("field.newPassword")} hint={t("register.passwordHint", { min: PASSWORD_MIN_LENGTH })}>
              <input name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
            </Field>
          </Form>
        </>
      ) : (
        <p className="error" role="alert">
          {t("error.email_token_invalid")}
        </p>
      )}
      <p className="muted">
        <Link href="/login">{t("login.title")}</Link>
      </p>
    </section>
  );
}
