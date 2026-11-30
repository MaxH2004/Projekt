import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { getTranslate } from "../lib/locale";
import { currentUser } from "../lib/session";
import { logout } from "./actions/auth";
import { LanguageSwitcher } from "./language-switcher";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getTranslate();
  return { title: t("app.name") };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { locale, t } = await getTranslate();
  const user = await currentUser();
  return (
    <html lang={locale}>
      <body>
        <header className="top">
          <strong className="brand">{t("app.name")}</strong>
          {user ? (
            <nav aria-label={t("nav.label")}>
              <Link href="/open-items">{t("nav.openItems")}</Link>
              <Link href="/bank/transactions">{t("nav.transactions")}</Link>
              <Link href="/tenancies">{t("nav.tenancies")}</Link>
              <Link href="/persons">{t("nav.persons")}</Link>
              <Link href="/properties">{t("nav.properties")}</Link>
              <Link href="/bank">{t("nav.bankAccounts")}</Link>
              <Link href="/settings">{t("nav.settings")}</Link>
            </nav>
          ) : null}
          <div className="top-right">
            <LanguageSwitcher locale={locale} t={t} />
            {user ? (
              <form action={logout}>
                <span className="muted">{user.organizationName}</span> <button type="submit">{t("auth.logout")}</button>
              </form>
            ) : null}
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
