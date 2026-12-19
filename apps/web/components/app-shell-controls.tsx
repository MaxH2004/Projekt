"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export interface ShellPropertyOption {
  readonly id: string;
  readonly name: string;
}

export interface ShellNotification {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly href: string;
  readonly tone: "warn" | "accent" | "default";
}

export function PropertyJumpSelect({
  properties,
  allLabel,
  filterLabel,
}: {
  properties: readonly ShellPropertyOption[];
  allLabel: string;
  filterLabel: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const match = pathname.match(/^\/properties\/([^/]+)/);
  const currentId = match && properties.some((p) => p.id === match[1]) ? match[1] : "all";

  return (
    <div className="header-property-filter">
      <label htmlFor="global-property-select" className="sr-only">
        {filterLabel}
      </label>
      <svg className="header-filter-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M4 21V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v16M2 21h20M8 8h2M12 8h2M8 12h2M12 12h2" />
      </svg>
      <select
        id="global-property-select"
        aria-label={filterLabel}
        value={currentId}
        onChange={(e) => {
          const val = e.target.value;
          if (val === "all") router.push("/properties");
          else router.push(`/properties/${val}`);
        }}
      >
        <option value="all">{allLabel}</option>
        {properties.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function NotificationBell({
  items,
  label,
  title,
  emptyLabel,
  openCountLabel,
}: {
  items: readonly ShellNotification[];
  label: string;
  title: string;
  emptyLabel: string;
  openCountLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="header-popover-wrap" ref={wrapRef}>
      <button
        type="button"
        className="header-icon-btn"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {items.length > 0 ? <span className="header-bell-dot" aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div className="header-popover" role="dialog" aria-label={title}>
          <div className="header-popover-head">
            <strong>{title}</strong>
            <span className={items.length > 0 ? "popover-count warn" : "popover-count ok"}>{openCountLabel}</span>
          </div>
          {items.length === 0 ? (
            <p className="muted small popover-empty">{emptyLabel}</p>
          ) : (
            <div className="popover-list">
              {items.map((item) => (
                <Link key={item.id} href={item.href} className="popover-item" onClick={() => setOpen(false)}>
                  <span className={`popover-dot popover-dot-${item.tone}`} aria-hidden="true" />
                  <span className="popover-item-copy">
                    <span className="popover-item-title">{item.title}</span>
                    <span className="popover-item-detail">{item.detail}</span>
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function MobileMenuToggle({ label }: { label: string }) {
  const pathname = usePathname();

  useEffect(() => {
    document.body.classList.remove("sidebar-open");
  }, [pathname]);

  return (
    <button
      type="button"
      className="mobile-menu-btn"
      aria-label={label}
      onClick={() => document.body.classList.toggle("sidebar-open")}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M3 6h18M3 12h18M3 18h18" />
      </svg>
    </button>
  );
}

export function MobileSidebarBackdrop({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="sidebar-backdrop"
      aria-label={label}
      onClick={() => document.body.classList.remove("sidebar-open")}
    />
  );
}
