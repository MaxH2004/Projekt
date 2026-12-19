import Link from "next/link";
import { Form } from "../../../components/form";
import { getTranslate } from "../../../lib/locale";
import { verifyEmailToken } from "../../actions/auth";

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const [{ t }, query] = await Promise.all([getTranslate(), searchParams]);
  const token = query.token?.trim() ?? "";

  return (
    <section className="card narrow">
      <h1>{t("verifyEmail.title")}</h1>
      {token ? (
        <>
          <p className="muted">{t("verifyEmail.intro")}</p>
          <Form action={verifyEmailToken} submit={t("verifyEmail.submit")} success={t("verifyEmail.success")}>
            <input type="hidden" name="token" value={token} />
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
