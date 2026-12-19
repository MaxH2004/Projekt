import type { BankTransactionView, Deadline, MeResponse, Property, RentCharge, Tenancy } from "@hv/contracts";
import { BrandMark, Icon, NavGroup, type IconName } from "@hv/ui";
import Link from "next/link";
import type { ReactNode } from "react";
import { logout } from "../app/actions/auth";
import { LanguageSwitcher } from "../app/language-switcher";
import { apiGetOptional } from "../lib/api";
import { getTranslate } from "../lib/locale";
import type { MessageKey } from "../lib/messages";
import { formatMoney, today } from "../lib/money";
import {
  MobileMenuToggle,
  MobileSidebarBackdrop,
  NotificationBell,
  PropertyJumpSelect,
  type ShellNotification,
} from "./app-shell-controls";
import { BrandWordmark } from "./brand-wordmark";
import { NavLink, type NavBadgeTone } from "./nav-link";

interface NavItem {
  readonly href: string;
  readonly key: MessageKey;
  readonly icon: IconName;
  readonly badgeKey?: "properties" | "tenancies" | "rent" | "bank" | "deadlines";
}

const NAV_GROUPS: readonly { readonly title?: MessageKey; readonly items: readonly NavItem[] }[] = [
  {
    items: [{ href: "/", key: "nav.overview", icon: "dashboard" }],
  },
  {
    title: "nav.group.portfolio",
    items: [
      { href: "/properties", key: "nav.properties", icon: "building", badgeKey: "properties" },
      { href: "/tenancies", key: "nav.tenancies", icon: "contract", badgeKey: "tenancies" },
      { href: "/persons", key: "nav.persons", icon: "users" },
    ],
  },
  {
    title: "nav.group.finance",
    items: [
      { href: "/rent", key: "nav.rent", icon: "wallet", badgeKey: "rent" },
      { href: "/bank", key: "nav.bank", icon: "bank", badgeKey: "bank" },
      { href: "/expenses", key: "nav.expenses", icon: "receipt" },
    ],
  },
  {
    title: "nav.group.reporting",
    items: [
      { href: "/settlements", key: "nav.settlements", icon: "calculator" },
      { href: "/reports", key: "nav.reports", icon: "chart" },
      { href: "/deadlines", key: "nav.deadlines", icon: "calendar", badgeKey: "deadlines" },
    ],
  },
];

function orgInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "UW";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

export async function AppShell({ me, children }: { me: MeResponse; children: ReactNode }) {
  const [{ locale, t }, properties, tenancies, openCharges, openBank, deadlines] = await Promise.all([
    getTranslate(),
    apiGetOptional<Property[]>("/properties"),
    apiGetOptional<Tenancy[]>("/tenancies"),
    apiGetOptional<RentCharge[]>("/charges?status=open"),
    apiGetOptional<BankTransactionView[]>("/bank-transactions?status=open"),
    apiGetOptional<Deadline[]>("/deadlines"),
  ]);

  const day = today();
  const propList = properties ?? [];
  const runningTenancies = (tenancies ?? []).filter((tn) => tn.startDate <= day && (tn.endDate === null || tn.endDate >= day));
  const overdueCharges = (openCharges ?? []).filter((c) => c.dueDate < day);
  const overdueCents = overdueCharges.reduce((s, c) => s + c.openCents, 0);
  const openBankList = openBank ?? [];
  const deadlineList = deadlines ?? [];

  const badges: Record<NonNullable<NavItem["badgeKey"]>, { count: number; tone: NavBadgeTone } | undefined> = {
    properties: propList.length > 0 ? { count: propList.length, tone: "default" } : undefined,
    tenancies: runningTenancies.length > 0 ? { count: runningTenancies.length, tone: "default" } : undefined,
    rent: overdueCharges.length > 0 ? { count: overdueCharges.length, tone: "warn" } : undefined,
    bank: openBankList.length > 0 ? { count: openBankList.length, tone: "accent" } : undefined,
    deadlines: deadlineList.length > 0 ? { count: deadlineList.length, tone: "default" } : undefined,
  };

  const notifications: ShellNotification[] = [];
  if (overdueCharges.length > 0) {
    notifications.push({
      id: "overdue-rent",
      title: t("shell.notif.overdueTitle"),
      detail: t("shell.notif.overdueDetail", {
        count: overdueCharges.length,
        amount: formatMoney(overdueCents, locale),
      }),
      href: "/rent",
      tone: "warn",
    });
  }
  if (openBankList.length > 0) {
    notifications.push({
      id: "open-bank",
      title: t("shell.notif.bankTitle", { count: openBankList.length }),
      detail: t("shell.notif.bankDetail"),
      href: "/bank",
      tone: "accent",
    });
  }
  if (deadlineList.length > 0) {
    notifications.push({
      id: "deadlines",
      title: t("shell.notif.deadlinesTitle", { count: deadlineList.length }),
      detail: t("shell.notif.deadlinesDetail"),
      href: "/deadlines",
      tone: "default",
    });
  }

  return (
    <div className="app-frame">
      <header className="app-topbar">
        <div className="topbar-left">
          <MobileMenuToggle label={t("shell.openMenu")} />
          <Link href="/" className="brand-link">
            <span className="brand-mark">
              <BrandMark size={30} />
            </span>
            <span className="brand-copy">
              <span className="brand-title-row">
                <BrandWordmark />
                <span className="brand-pill">{t("shell.productTag")}</span>
              </span>
              <span className="org">{me.organizationName}</span>
            </span>
          </Link>
          <PropertyJumpSelect
            properties={propList.map((p) => ({ id: p.id, name: p.name }))}
            allLabel={t("shell.allProperties", { count: propList.length })}
            filterLabel={t("shell.propertyFilter")}
          />
        </div>
        <div className="topbar-right">
          <Link href="/properties" className="button topbar-cta">
            <Icon name="plus" size={14} />
            <span>{t("properties.new")}</span>
          </Link>
          <NotificationBell
            items={notifications}
            label={t("shell.notifications")}
            title={t("shell.notificationsTitle")}
            emptyLabel={t("shell.notificationsEmpty")}
            openCountLabel={t("shell.notificationsOpen", { count: notifications.length })}
          />
          <LanguageSwitcher locale={locale} t={t} />
          <Link href="/account" className="topbar-avatar" title={t("nav.account")} aria-label={t("nav.account")}>
            {orgInitials(me.organizationName)}
          </Link>
          <form action={logout}>
            <button type="submit" className="link-button topbar-logout">
              {t("nav.logout")}
            </button>
          </form>
        </div>
      </header>

      <MobileSidebarBackdrop label={t("shell.closeMenu")} />

      <div className="app-shell">
        <aside className="app-sidebar">
          <nav className="app-nav" aria-label={t("nav.label")}>
            {NAV_GROUPS.map((group, idx) => (
              <NavGroup key={group.title ?? idx} title={group.title ? t(group.title) : undefined}>
                {group.items.map((item) => {
                  const b = item.badgeKey ? badges[item.badgeKey] : undefined;
                  return (
                    <NavLink
                      key={item.href}
                      href={item.href}
                      label={t(item.key)}
                      icon={<Icon name={item.icon} />}
                      badge={b?.count}
                      badgeTone={b?.tone}
                    />
                  );
                })}
              </NavGroup>
            ))}
          </nav>
          <div className="sidebar-footer">
            <NavLink href="/account" label={t("nav.account")} icon={<Icon name="settings" />} />
          </div>
        </aside>
        <div className="app-content">
          <main className="app-main">{children}</main>
        </div>
      </div>
    </div>
  );
}
