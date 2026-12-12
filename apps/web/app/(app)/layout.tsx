import type { MeResponse } from "@hv/contracts";
import { Icon, NavGroup, type IconName } from "@hv/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { NavLink } from "../../components/nav-link";
import { apiGet } from "../../lib/api";
import { getTranslate } from "../../lib/locale";
import type { MessageKey } from "../../lib/messages";
import { logout } from "../actions/auth";
import { LanguageSwitcher } from "../language-switcher";

interface NavItem {
  readonly href: string;
  readonly key: MessageKey;
  readonly icon: IconName;
}

const NAV_GROUPS: readonly { readonly title?: MessageKey; readonly items: readonly NavItem[] }[] = [
  {
    items: [{ href: "/", key: "nav.overview", icon: "dashboard" }],
  },
  {
    title: "nav.group.portfolio",
    items: [
      { href: "/properties", key: "nav.properties", icon: "building" },
      { href: "/tenancies", key: "nav.tenancies", icon: "contract" },
      { href: "/persons", key: "nav.persons", icon: "users" },
    ],
  },
  {
    title: "nav.group.finance",
    items: [
      { href: "/rent", key: "nav.rent", icon: "wallet" },
      { href: "/bank", key: "nav.bank", icon: "bank" },
      { href: "/expenses", key: "nav.expenses", icon: "receipt" },
    ],
  },
  {
    title: "nav.group.reporting",
    items: [
      { href: "/settlements", key: "nav.settlements", icon: "calculator" },
      { href: "/reports", key: "nav.reports", icon: "chart" },
      { href: "/deadlines", key: "nav.deadlines", icon: "calendar" },
    ],
  },
];

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await apiGet<MeResponse>("/auth/me");
  const { locale, t } = await getTranslate();
  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <Link href="/" className="brand-link">
            <span className="brand-mark">
              <Icon name="building" size={18} />
            </span>
            <span className="brand-copy">
              <span className="brand">{t("app.name")}</span>
              <span className="org">{me.organizationName}</span>
            </span>
          </Link>
        </div>
        <nav className="app-nav" aria-label={t("nav.label")}>
          {NAV_GROUPS.map((group, idx) => (
            <NavGroup key={group.title ?? idx} title={group.title ? t(group.title) : undefined}>
              {group.items.map((item) => (
                <NavLink key={item.href} href={item.href} label={t(item.key)} icon={<Icon name={item.icon} />} />
              ))}
            </NavGroup>
          ))}
        </nav>
        <div className="sidebar-footer">
          <NavLink href="/account" label={t("nav.account")} icon={<Icon name="settings" />} />
        </div>
      </aside>
      <div className="app-content">
        <header className="app-header">
          <span className="header-org">{me.organizationName}</span>
          <div className="header-tools">
            <LanguageSwitcher locale={locale} t={t} />
            <form action={logout}>
              <button type="submit" className="link-button">
                {t("nav.logout")}
              </button>
            </form>
          </div>
        </header>
        <main className="app-main">{children}</main>
      </div>
    </div>
  );
}
