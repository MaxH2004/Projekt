import Link from "next/link";
import { Field } from "../../../components/field";
import { Form } from "../../../components/form";
import { getTranslate } from "../../../lib/locale";
import { requestPasswordReset } from "../../actions/auth";

export default async function ForgotPasswordPage() {
  const { t } = await getTranslate();

  return (
    <section className="card narrow">
      <h1>{t("passwordReset.requestTitle")}</h1>
      <p className="muted">{t("passwordReset.requestIntro")}</p>
      <Form action={requestPasswordReset} submit={t("passwordReset.requestSubmit")} success={t("passwordReset.requestSuccess")}>
        <Field label={t("field.email")}>
          <input name="email" type="email" autoComplete="username" required />
        </Field>
      </Form>
      <p className="muted">
        <Link href="/login">{t("login.title")}</Link>
      </p>
    </section>
  );
}
