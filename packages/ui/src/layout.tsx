import type { ReactNode } from "react";

/** Section container with optional heading and right-aligned actions. */
export function Card({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className ? `card ${className}` : "card"}>
      {title || actions ? (
        <div className="card-head">
          {title ? <h2>{title}</h2> : null}
          {actions}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Page heading row with optional right-aligned tools or filter form. */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="card-head">
      <h1>{title}</h1>
      {actions}
    </div>
  );
}

/** Muted message for an empty list or table inside a card. */
export function EmptyState({ message }: { message: string }) {
  return <p className="card muted">{message}</p>;
}

/** Short status badge. */
export function Badge({ label, tone }: { label: string; tone?: "default" | "ok" }) {
  return <span className={tone === "ok" ? "badge ok" : "badge"}>{label}</span>;
}
