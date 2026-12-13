import { formatIban, PASSWORD_MIN_LENGTH, type MeResponse, type OrganizationDetails } from "@hv/contracts";
import Link from "next/link";
import { Field } from "../../../components/field";
import { Form } from "../../../components/form";
import { TotpPanel } from "../../../components/totp-panel";
import { apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import {
  changeEmail,
  changePassword,
  disableTotp,
  enableTotp,
  regenerateRecoveryCodes,
  renameOrganization,
  saveOrganizationDetails,
  startTotpSetup,
} from "../../actions/account";

export default async function AccountPage() {
  const { t } = await getTranslate();
  const [me, details] = await Promise.all([apiGet<MeResponse>("/auth/me"), apiGet<OrganizationDetails>("/organization/details")]);
  return (
    <>
      <h1>{t("account.title")}</h1>
      <p>
        <Link href="/account/audit">{t("audit.title")}</Link>
      </p>
      <section className="card">
        <dl className="facts">
          <div className="fact">
            <dt>{t("field.email")}</dt>
            <dd>{me.email}</dd>
          </div>
          <div className="fact">
            <dt>{t("field.organizationName")}</dt>
            <dd>{me.organizationName}</dd>
          </div>
        </dl>
      </section>
      <div className="columns">
        <section className="card">
          <h2>{t("account.organization")}</h2>
          <Form action={renameOrganization} submit={t("action.save")} success={t("account.renamed")} resetOnSuccess={false}>
            <Field label={t("field.organizationName")}>
              <input name="name" required maxLength={200} defaultValue={me.organizationName} />
            </Field>
          </Form>
        </section>
        <section className="card">
          <h2>{t("account.export")}</h2>
          <p className="muted">{t("account.exportHint")}</p>
          <a className="button" href="/account/export">
            {t("account.exportDownload")}
          </a>
        </section>
      </div>
      <section className="card">
        <h2>{t("account.details")}</h2>
        <p className="muted">{t("account.detailsHint")}</p>
        <Form action={saveOrganizationDetails} submit={t("action.save")} className="form inline" resetOnSuccess={false}>
          <Field label={t("field.street")}>
            <input name="street" maxLength={200} defaultValue={details.street ?? ""} />
          </Field>
          <Field label={t("field.postalCode")}>
            <input name="postalCode" maxLength={20} defaultValue={details.postalCode ?? ""} />
          </Field>
          <Field label={t("field.city")}>
            <input name="city" maxLength={200} defaultValue={details.city ?? ""} />
          </Field>
          <Field label={t("field.accountHolder")}>
            <input name="accountHolder" maxLength={200} defaultValue={details.accountHolder ?? ""} />
          </Field>
          <Field label={t("field.iban")} hint={t("account.ibanHint")}>
            <input name="iban" maxLength={42} autoComplete="off" spellCheck={false} defaultValue={details.iban ? formatIban(details.iban) : ""} />
          </Field>
        </Form>
      </section>
      <TotpPanel
        totpEnabled={me.totpEnabled}
        startAction={startTotpSetup}
        enableAction={enableTotp}
        regenerateAction={regenerateRecoveryCodes}
        disableAction={disableTotp}
        labels={{
          totpTitle: t("account.totp"),
          totpEnabled: t("account.totpEnabled"),
          totpIntro: t("account.totpIntro"),
          totpStart: t("account.totpStart"),
          totpStep1: t("account.totpStep1"),
          totpOpenApp: t("account.totpOpenApp"),
          totpStep2: t("account.totpStep2"),
          totpEnable: t("account.totpEnable"),
          recoveryCodes: t("account.recoveryCodes"),
          recoveryCodesHint: t("account.recoveryCodesHint"),
          recoveryCodesNoted: t("account.recoveryCodesNoted"),
          newRecoveryCodes: t("account.newRecoveryCodes"),
          totpDisable: t("account.totpDisable"),
          totpDisableHint: t("account.totpDisableHint"),
          password: t("field.password"),
          totpCode: t("field.totpCode"),
          secondFactor: t("field.secondFactor"),
        }}
      />
      <div className="columns">
        <section className="card">
          <h2>{t("account.changePassword")}</h2>
          <Form action={changePassword} submit={t("action.save")} success={t("account.passwordChanged")}>
            <Field label={t("field.currentPassword")}>
              <input name="currentPassword" type="password" autoComplete="current-password" required />
            </Field>
            <Field label={t("field.newPassword")} hint={t("register.passwordHint", { min: PASSWORD_MIN_LENGTH })}>
              <input name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
            </Field>
            {me.totpEnabled ? (
              <Field label={t("field.secondFactor")}>
                <input name="code" autoComplete="one-time-code" required maxLength={24} data-field="totpCode recoveryCode" />
              </Field>
            ) : null}
          </Form>
        </section>
        <section className="card">
          <h2>{t("account.changeEmail")}</h2>
          <Form action={changeEmail} submit={t("action.save")} success={t("account.emailChanged")}>
            <Field label={t("field.newEmail")}>
              <input name="email" type="email" autoComplete="email" required />
            </Field>
            <Field label={t("field.password")}>
              <input name="password" type="password" autoComplete="current-password" required />
            </Field>
            {me.totpEnabled ? (
              <Field label={t("field.secondFactor")}>
                <input name="code" autoComplete="one-time-code" required maxLength={24} data-field="totpCode recoveryCode" />
              </Field>
            ) : null}
          </Form>
        </section>
      </div>
    </>
  );
}
