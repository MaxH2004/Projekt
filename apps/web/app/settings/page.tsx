import Link from "next/link";
import { ERROR_CODES } from "@hv/contracts";
import { redirect } from "next/navigation";
import { getTranslate } from "../../lib/locale";
import type { MessageKey } from "../../lib/messages";
import { currentUser } from "../../lib/session";
import { TotpManage, TotpSetup, type SecurityTexts } from "./totp-setup";

export default async function SettingsPage() {
  const { t } = await getTranslate();
  const user = await currentUser();
  if (!user) redirect("/login");
  const texts: SecurityTexts = {
    start: t("security.totpStart"),
    secretLabel: t("security.totpSecret"),
    linkLabel: t("security.totpLink"),
    codeLabel: t("field.totpCode"),
    secondFactorLabel: t("security.secondFactor"),
    passwordLabel: t("field.password"),
    confirm: t("security.totpConfirm"),
    codesIntro: t("security.recoveryIntro"),
    renew: t("security.recoveryRenew"),
    disable: t("security.totpDisable"),
    disabled: t("security.totpDisabled"),
    errors: Object.fromEntries([...ERROR_CODES.map((code) => [code, t(`error.${code}` as MessageKey)]), ["unknown", t("error.unknown")]]),
  };
  return (
    <main className="narrow">
      <h1>{t("nav.settings")}</h1>
      <p>
        {t("field.email")}: {user.email}
      </p>
      <h2>{t("security.totpTitle")}</h2>
      {user.totpEnabled ? (
        <>
          <p className="ok">{t("security.totpOn")}</p>
          <TotpManage texts={texts} />
        </>
      ) : (
        <>
          <p className="muted">{t("security.totpOff")}</p>
          <TotpSetup texts={texts} />
        </>
      )}
      <h2>{t("audit.title")}</h2>
      <p>
        <Link href="/settings/audit-log">{t("audit.open")}</Link>
      </p>
    </main>
  );
}
