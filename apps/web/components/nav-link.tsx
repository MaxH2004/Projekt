"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export type NavBadgeTone = "default" | "warn" | "accent" | "ok";

export function NavLink({
  href,
  label,
  icon,
  badge,
  badgeTone = "default",
  onNavigate,
}: {
  href: string;
  label: string;
  icon?: ReactNode;
  badge?: number;
  badgeTone?: NavBadgeTone;
  onNavigate?: () => void;
}) {
  const path = usePathname();
  const active = href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      className={active ? "nav-link active" : "nav-link"}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
    >
      <span className="nav-link-main">
        {icon}
        <span>{label}</span>
      </span>
      {badge !== undefined ? <span className={`nav-badge nav-badge-${badgeTone}`}>{badge}</span> : null}
    </Link>
  );
}
