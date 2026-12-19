import { ERROR_CODES, formatIban, PASSWORD_MIN_LENGTH, type ErrorCode, type MeResponse, type OAuthProvidersResponse, type OrganizationDetails } from "@hv/contracts";
import Link from "next/link";
import { Field } from "../../../components/field";
import { ActionButton, Form } from "../../../components/form";
import { TotpPanel } from "../../../components/totp-panel";
import { apiGet, apiRequest } from "../../../lib/api";
import { BACKGROUND_PRESETS, backgroundImagePath, getBackgroundPreset } from "../../../lib/background";
import { getTranslate } from "../../../lib/locale";
import { setBackground } from "../../actions/set-background";
import {
  changeEmail,
  changePassword,
  disableTotp,
  enableTotp,
  linkOAuthProvider,
  regenerateRecoveryCodes,
  renameOrganization,
  saveOrganizationDetails,
  startTotpSetup,
  unlinkOAuthProvider,
} from "../../actions/account";

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ oauth?: string; oauthError?: string }> }) {
  const [{ t }, me, details, oauthRes, query, activeBg] = await Promise.all([
    getTranslate(),
    apiGet<MeResponse>("/auth/me"),
    apiGet<OrganizationDetails>("/organization/details"),
    apiRequest("GET", "/auth/oauth/providers"),
    searchParams,
    getBackgroundPreset(),
  ]);
  const availableProviders = oauthRes.ok ? ((await oauthRes.json()) as OAuthProvidersResponse).providers : [];
  const linkedByProvider = new Map(me.oauthProviders.map((o) => [o.provider, o]));
  const oauthError =
    query.oauthError && (ERROR_CODES as readonly string[]).includes(query.oauthError) ? (query.oauthError as ErrorCode) : null;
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
          <Field label={t("account.autoGenerateCharges")} hint={t("account.autoGenerateChargesHint")}>
            <select name="autoGenerateCharges" defaultValue={details.autoGenerateCharges ? "true" : "false"}>
              <option value="true">{t("common.yes")}</option>
              <option value="false">{t("common.no")}</option>
            </select>
          </Field>
        </Form>
      </section>
      <section className="card">
        <h2>{t("account.background.title")}</h2>
        <p className="muted">{t("account.background.hint")}</p>
        <div className="bg-preset-grid">
          {BACKGROUND_PRESETS.map((preset) => {
            const img = backgroundImagePath(preset);
            const active = activeBg.id === preset;
            return (
              <form key={preset} action={setBackground}>
                <input type="hidden" name="background" value={preset} />
                <button type="submit" className={active ? "bg-preset-card active" : "bg-preset-card"}>
                  <span className="bg-preset-thumb" style={img ? { backgroundImage: `url('${img}')` } : undefined}>
                    {img ? null : t("account.background.noneShort")}
                  </span>
                  <span className="bg-preset-meta">
                    <span className="bg-preset-name">{t(`account.background.${preset}`)}</span>
                    <span className="bg-preset-sub">{active ? t("account.background.active") : t("account.background.choose")}</span>
                  </span>
                </button>
              </form>
            );
          })}
        </div>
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
      {availableProviders.length > 0 || me.oauthProviders.length > 0 ? (
        <section className="card">
          <h2>{t("account.oauthTitle")}</h2>
          <p className="muted">{t("account.oauthHint")}</p>
          {query.oauth === "linked" ? <p className="success">{t("account.oauthLinked")}</p> : null}
          {oauthError ? (
            <p className="error" role="alert">
              {t(`error.${oauthError}`)}
            </p>
          ) : null}
          <ul className="oauth-list">
            {[...new Set([...availableProviders, ...me.oauthProviders.map((o) => o.provider)])].map((provider) => {
              const linked = linkedByProvider.get(provider);
              const canUnlink = me.hasPassword || me.oauthProviders.length > 1;
              return (
                <li key={provider} className="oauth-list-item">
                  <div>
                    <strong>{t(`oauth.provider.${provider}`)}</strong>
                    {linked ? (
                      <span className="muted small"> · {linked.email ?? t("account.oauthConnected")}</span>
                    ) : (
                      <span className="muted small"> · {t("account.oauthNotConnected")}</span>
                    )}
                  </div>
                  {linked ? (
                    canUnlink ? (
                      <ActionButton action={unlinkOAuthProvider.bind(null, provider)} label={t("account.oauthUnlink")} className="link-button" />
                    ) : (
                      <span className="muted small">{t("account.oauthLastMethod")}</span>
                    )
                  ) : (
                    <form action={linkOAuthProvider.bind(null, provider)}>
                      <button type="submit" className="button">
                        {t("account.oauthLink")}
                      </button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <div className="columns">
        <section className="card">
          <h2>{me.hasPassword ? t("account.changePassword") : t("account.setPassword")}</h2>
          <Form action={changePassword} submit={t("action.save")} success={t("account.passwordChanged")}>
            {me.hasPassword ? (
              <Field label={t("field.currentPassword")}>
                <input name="currentPassword" type="password" autoComplete="current-password" required />
              </Field>
            ) : null}
            <Field label={t("field.newPassword")} hint={t("register.passwordHint", { min: PASSWORD_MIN_LENGTH })}>
              <input name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />
            </Field>
            {me.hasPassword && me.totpEnabled ? (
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
