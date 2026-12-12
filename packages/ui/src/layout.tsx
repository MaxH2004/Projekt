import type { ReactNode } from "react";

export type Tone = "default" | "ok" | "warn" | "danger";

/** Section container with optional heading, subtitle and right-aligned actions. */
export function Card({
  title,
  subtitle,
  actions,
  children,
  className,
}: {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className ? `card ${className}` : "card"}>
      {title || actions ? (
        <div className="card-head">
          <div>
            {title ? <h2>{title}</h2> : null}
            {subtitle ? <p className="muted small card-subtitle">{subtitle}</p> : null}
          </div>
          {actions}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Page heading row with optional subtitle and right-aligned tools or filter form. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p className="muted page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

/** Muted message for an empty list or table inside a card. */
export function EmptyState({ message }: { message: string }) {
  return <p className="card muted">{message}</p>;
}

/** Short status badge. */
export function Badge({ label, tone = "default" }: { label: string; tone?: Tone }) {
  return <span className={tone === "default" ? "badge" : `badge ${tone}`}>{label}</span>;
}

/** Single KPI metric display inside a dashboard grid. */
export function StatTile({
  value,
  label,
  hint,
  icon,
  tone = "default",
  footer,
}: {
  value: ReactNode;
  label: string;
  hint?: string;
  icon?: ReactNode;
  tone?: Tone;
  footer?: ReactNode;
}) {
  return (
    <div className={tone === "default" ? "stat-inner" : `stat-inner ${tone}`}>
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        {icon ? <span className="stat-icon">{icon}</span> : null}
      </div>
      <span className="stat-value">{value}</span>
      {hint ? <span className="stat-hint">{hint}</span> : null}
      {footer}
    </div>
  );
}

/** Accessible horizontal progress bar (0..100). */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="progress" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="progress-fill" style={{ width: `${clamped}%` }} />
    </div>
  );
}

/** Sidebar navigation section grouping related destinations. */
export function NavGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="nav-group">
      {title ? <div className="nav-group-title">{title}</div> : null}
      <div className="nav-group-items">{children}</div>
    </div>
  );
}
