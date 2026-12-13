"use client";

import { BrandMark } from "@hv/ui";
import Link from "next/link";
import { useEffect, useState } from "react";
import { BrandWordmark } from "./brand-wordmark";

export interface LandingCopy {
  login: string;
  register: string;
  startFree: string;
  toLogin: string;
  heroKicker: string;
  heroTitle: string;
  heroLead: string;
  heroHint: string;
  bankTitle: string;
  bankSubtitle: string;
  bankBadgeOpen: string;
  bankBadgeAll: string;
  bankSuggestionLabel: string;
  bankBooked: string;
  bankBookRent: string;
  bankBookExpense: string;
  bankReset: string;
  bankFootHint: string;
  bankFootAll: string;
  bankTagKnown: string;
  bankTagAmount: string;
  bankTagName: string;
  bankTagVendor: string;
  marquee: readonly string[];
  reliefKicker: string;
  reliefTitle: string;
  reliefLead: string;
  reliefManual: string;
  reliefAuto: string;
  reliefTasks: readonly string[];
  reliefAutomatic: string;
  reliefPerMonthManual: string;
  reliefPerMonthAuto: string;
  flowKicker: string;
  flowTitle: string;
  flowSteps: readonly { kicker: string; title: string; short: string; desc: string }[];
  calcKicker: string;
  calcTitle: string;
  calcLead: string;
  calcUnitsLabel: string;
  calcUnitSingular: string;
  calcUnitPlural: string;
  calcOptSettlement: string;
  calcOptBank: string;
  calcOptTax: string;
  calcManualLabel: string;
  calcAutoLabel: string;
  calcSavedLabel: string;
  calcHoursPerYear: string;
  calcHoursWord: string;
  calcDaysNote: string;
  calcCtaPrefix: string;
  calcCtaSuffix: string;
  distKicker: string;
  distTitle: string;
  distLead: string;
  distCostsHeader: string;
  distSumLabel: string;
  distKeyArea: string;
  distKeyUnits: string;
  distKeyUse: string;
  distUnitWord: string;
  distSampleLink: string;
  distCosts: readonly { id: string; label: string; amt: number; defaultKey: "area" | "units" | "use" }[];
  compareKicker: string;
  compareTitle: string;
  compareCols: readonly { kicker: string; title: string; body: string }[];
  faqKicker: string;
  faqTitle: string;
  faqs: readonly { q: string; a: string }[];
  finalKicker: string;
  finalTitle: string;
  footerTagline: string;
}

interface DemoTx {
  id: string;
  date: string;
  who: string;
  ref: string;
  amt: number;
  kind: "rent" | "expense";
  suggestion: string;
  tags: readonly string[];
  booked: boolean;
}

const DEMO_UNITS = [
  { label: "EG links", area: 78.5, use: 4770 },
  { label: "EG rechts", area: 64.0, use: 3830 },
  { label: "1. OG", area: 92.0, use: 5720 },
  { label: "DG Studio", area: 54.0, use: 3920 },
] as const;

const TASK_MINUTES = [
  { manual: 45, auto: 5 },
  { manual: 60, auto: 10 },
  { manual: 75, auto: 12 },
  { manual: 20, auto: 0 },
  { manual: 40, auto: 6 },
] as const;

const STACK_COLORS = ["#13294B", "#009BC2", "#5ECAE6", "#CBD5E1"] as const;

export function LandingPage({ copy, locale }: { copy: LandingCopy; locale: string }) {
  const fmtEur = (val: number) => val.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  const fmtNum = (val: number, d = 0) => val.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });

  const initialTxs = (): DemoTx[] => [
    { id: "b1", date: "02.12.", who: "Anna Lindner", ref: "EG links", amt: 1610, kind: "rent", suggestion: "EG links · Anna Lindner", tags: [copy.bankTagKnown, copy.bankTagAmount], booked: true },
    { id: "b2", date: "03.12.", who: "Miriam Kaya", ref: "1. OG", amt: 1910, kind: "rent", suggestion: "1. OG · Miriam Kaya", tags: [copy.bankTagKnown, copy.bankTagName], booked: false },
    { id: "b3", date: "04.12.", who: "Stadtwerke", ref: "Gas", amt: -480, kind: "expense", suggestion: "Sonnenstraße 14", tags: [copy.bankTagVendor], booked: false },
    { id: "b4", date: "05.12.", who: "Tobias Weber", ref: "EG rechts", amt: 1320, kind: "rent", suggestion: "EG rechts · Tobias Weber", tags: [copy.bankTagAmount, copy.bankTagName], booked: false },
  ];

  const [txs, setTxs] = useState<DemoTx[]>(initialTxs);
  const [withAuto, setWithAuto] = useState(true);
  const [flowStep, setFlowStep] = useState(0);
  const [units, setUnits] = useState(4);
  const [optSettlement, setOptSettlement] = useState(true);
  const [optBank, setOptBank] = useState(true);
  const [optTax, setOptTax] = useState(true);
  const [costId, setCostId] = useState(copy.distCosts[0]?.id ?? "water");
  const [distKey, setDistKey] = useState<"area" | "units" | "use">(copy.distCosts[0]?.defaultKey ?? "area");

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (mq.matches) return;
    const id = window.setInterval(() => setFlowStep((s) => (s + 1) % 3), 3600);
    return () => window.clearInterval(id);
  }, []);

  const openCount = txs.filter((t) => !t.booked).length;
  const bookedCount = txs.length - openCount;

  const manualMonthMin = TASK_MINUTES.reduce((a, x) => a + x.manual, 0);
  const autoMonthMin = TASK_MINUTES.reduce((a, x) => a + x.auto, 0);

  const manualYearHrs = Math.round(units * ((optSettlement ? 3.2 : 0.6) + (optBank ? 2.4 : 0.4) + (optTax ? 1.8 : 0.3)) + 5);
  const autoYearHrs = Math.max(2, Math.round(manualYearHrs * 0.22));
  const savedYearHrs = Math.max(1, manualYearHrs - autoYearHrs);

  const activeCost = copy.distCosts.find((c) => c.id === costId) ?? copy.distCosts[0]!;
  const weights = DEMO_UNITS.map((u) => (distKey === "area" ? u.area : distKey === "units" ? 1 : u.use));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  return (
    <div className="lp">
      {/* Header without distracting anchor row */}
      <header className="lp-header">
        <div className="lp-wrap lp-header-inner">
          <Link href="/" className="brand-link">
            <span className="brand-mark">
              <BrandMark size={30} />
            </span>
            <BrandWordmark />
          </Link>
          <div className="lp-header-actions">
            <Link href="/login" className="lp-link-login">
              {copy.login}
            </Link>
            <Link href="/register" className="lp-btn-primary">
              {copy.register}
            </Link>
          </div>
        </div>
      </header>

      {/* 1. Hero + Realistic App Bank-Booking Demo */}
      <section className="lp-section">
        <div className="lp-wrap lp-grid-2">
          <div className="lp-col-6">
            <div className="lp-kicker">{copy.heroKicker}</div>
            <h1 className="lp-h1">{copy.heroTitle}</h1>
            <p className="lp-lead">{copy.heroLead}</p>
            <div className="lp-cta-row">
              <Link href="/register" className="lp-btn-primary">
                {copy.startFree}
              </Link>
              <Link href="/login" className="lp-btn-secondary">
                {copy.toLogin}
              </Link>
            </div>
            <p className="muted small" style={{ marginTop: "0.9rem" }}>
              {copy.heroHint}
            </p>
          </div>

          <div className="lp-col-6">
            <div className="lp-demo-box">
              <div className="lp-demo-head">
                <div>
                  <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>{copy.bankTitle}</div>
                  <div className="muted small">{copy.bankSubtitle}</div>
                </div>
                <span className={openCount === 0 ? "lp-tag ok" : "lp-tag"}>
                  {openCount === 0 ? copy.bankBadgeAll : copy.bankBadgeOpen.replace("{count}", String(openCount))}
                </span>
              </div>

              <div>
                {txs.map((tx) => (
                  <div key={tx.id} className={tx.booked ? "lp-demo-row booked" : "lp-demo-row"}>
                    <div className="lp-demo-row-top">
                      <div>
                        <span className="muted small" style={{ marginRight: "0.5rem" }}>
                          {tx.date}
                        </span>
                        <strong>{tx.who}</strong>{" "}
                        <span className="muted small">{tx.ref}</span>
                      </div>
                      <span className="num" style={{ fontWeight: 600, color: tx.amt > 0 ? "var(--ok)" : "var(--text)" }}>
                        {tx.amt > 0 ? "+" : "−"}
                        {fmtEur(Math.abs(tx.amt))}
                      </span>
                    </div>
                    <div className="lp-demo-row-bot">
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center" }}>
                        <span className="muted">
                          {copy.bankSuggestionLabel} <strong style={{ color: "var(--text)" }}>{tx.suggestion}</strong>
                        </span>
                        {!tx.booked &&
                          tx.tags.map((tag) => (
                            <span key={tag} className="lp-tag">
                              {tag}
                            </span>
                          ))}
                      </div>
                      {tx.booked ? (
                        <span style={{ color: "var(--ok)", fontWeight: 600 }}>✓ {copy.bankBooked}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setTxs((prev) => prev.map((x) => (x.id === tx.id ? { ...x, booked: true } : x)))}
                          style={{ padding: "0.28rem 0.65rem", fontSize: "0.78rem" }}
                        >
                          {tx.kind === "rent" ? copy.bankBookRent : copy.bankBookExpense}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="lp-demo-foot">
                <div className="lp-bar-track">
                  <div className="lp-bar-fill" style={{ width: `${(bookedCount / txs.length) * 100}%` }} />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "0.5rem", fontSize: "0.78rem" }}>
                  {openCount === 0 ? (
                    <>
                      <span style={{ color: "var(--ok)", fontWeight: 600 }}>✓ {copy.bankFootAll}</span>
                      <button type="button" className="link-button" onClick={() => setTxs(initialTxs())}>
                        {copy.bankReset}
                      </button>
                    </>
                  ) : (
                    <span className="muted">
                      {bookedCount}/{txs.length} · {copy.bankFootHint}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Marquee */}
      <div className="lp-marquee-wrap" aria-hidden="true">
        <div className="lp-marquee">
          {[...copy.marquee, ...copy.marquee].map((item, idx) => (
            <span key={`${item}-${idx}`} className="lp-marquee-item">
              <span className={idx % 2 === 0 ? "lp-dot" : "lp-dot navy"} />
              {item}
            </span>
          ))}
        </div>
      </div>

      {/* 2. Monthly Time Relief Comparison */}
      <section className="lp-section">
        <div className="lp-wrap lp-grid-2" style={{ alignItems: "start" }}>
          <div className="lp-col-5">
            <div className="lp-kicker">{copy.reliefKicker}</div>
            <h2 className="lp-h2">{copy.reliefTitle}</h2>
            <p className="muted" style={{ marginBottom: "1.25rem" }}>
              {copy.reliefLead}
            </p>
            <div className="lp-toggle-group">
              <button type="button" className={!withAuto ? "lp-toggle-btn active" : "lp-toggle-btn"} onClick={() => setWithAuto(false)}>
                {copy.reliefManual}
              </button>
              <button type="button" className={withAuto ? "lp-toggle-btn active" : "lp-toggle-btn"} onClick={() => setWithAuto(true)}>
                {copy.reliefAuto}
              </button>
            </div>
          </div>

          <div className="lp-col-7 lp-panel">
            <div style={{ display: "grid", gap: "1.1rem" }}>
              {copy.reliefTasks.map((label, idx) => {
                const mins = withAuto ? TASK_MINUTES[idx]!.auto : TASK_MINUTES[idx]!.manual;
                const pct = mins === 0 ? 0 : Math.max(4, (mins / 75) * 100);
                return (
                  <div key={label}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", marginBottom: "0.35rem", fontSize: "0.9rem" }}>
                      <span>{label}</span>
                      <span className="num" style={{ fontWeight: 600, color: withAuto ? "var(--accent-hover)" : "var(--text)" }}>
                        {mins === 0 ? copy.reliefAutomatic : `${mins} Min.`}
                      </span>
                    </div>
                    <div className="lp-bar-track">
                      <div className="lp-bar-fill" style={{ width: `${pct}%`, background: withAuto ? "var(--accent)" : "#94a3b8" }} />
                    </div>
                  </div>
                );
              })}
            </div>
            <div style={{ marginTop: "1.35rem", paddingTop: "1rem", borderTop: "1px solid var(--border)" }}>
              <span style={{ fontFamily: "var(--font-editorial)", fontSize: "1.75rem", color: withAuto ? "var(--accent-hover)" : "var(--text)" }}>
                {withAuto ? `ca. ${autoMonthMin} Min.` : `ca. ${Math.round(manualMonthMin / 60)} Std.`}
              </span>{" "}
              <span className="muted small">
                {withAuto
                  ? copy.reliefPerMonthAuto.replace("{pct}", String(Math.round((1 - autoMonthMin / manualMonthMin) * 100)))
                  : copy.reliefPerMonthManual}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Animated 3-Step Workflow */}
      <section className="lp-section">
        <div className="lp-wrap">
          <div className="lp-kicker">{copy.flowKicker}</div>
          <h2 className="lp-h2" style={{ maxWidth: "42rem", marginBottom: "1.75rem" }}>
            {copy.flowTitle}
          </h2>
          <div className="lp-panel">
            <div style={{ overflowX: "auto" }}>
              <svg viewBox="0 0 900 120" style={{ width: "100%", minWidth: "560px", height: "auto", display: "block" }} role="img" aria-label={copy.flowTitle}>
                <line x1="230" y1="60" x2="335" y2="60" stroke="#009BC2" strokeWidth="1.6" className="lp-flow-line" />
                <line x1="565" y1="60" x2="670" y2="60" stroke="#13294B" strokeWidth="1.6" className="lp-flow-line" />
                {copy.flowSteps.map((step, i) => {
                  const x = i === 0 ? 10 : i === 1 ? 335 : 670;
                  const w = i === 1 ? 230 : 220;
                  const active = flowStep === i;
                  return (
                    <g key={step.kicker} onClick={() => setFlowStep(i)} style={{ cursor: "pointer" }}>
                      <rect
                        x={x}
                        y={16}
                        width={w}
                        height={88}
                        rx={3}
                        fill={active ? "#EBF8FC" : "#FFFFFF"}
                        stroke={active ? "#009BC2" : "#CBD5E1"}
                        strokeWidth={active ? 2 : 1.2}
                      />
                      <text x={x + 18} y={52} fill="#13294B" fontSize="15" fontWeight="700">
                        {step.title}
                      </text>
                      <text x={x + 18} y={76} fill="#64748B" fontSize="12.5">
                        {step.short}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
            <div className="lp-grid-3" style={{ marginTop: "1.5rem" }}>
              {copy.flowSteps.map((step, i) => (
                <button
                  key={step.kicker}
                  type="button"
                  onClick={() => setFlowStep(i)}
                  style={{
                    textAlign: "left",
                    background: "transparent",
                    border: 0,
                    borderTop: `2px solid ${flowStep === i ? "var(--accent)" : "var(--border)"}`,
                    borderRadius: 0,
                    padding: "0.85rem 0 0",
                    color: "var(--text)",
                    opacity: flowStep === i ? 1 : 0.65,
                    display: "block",
                  }}
                >
                  <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.1em", fontWeight: 700, color: "var(--accent)" }}>
                    {step.kicker}
                  </div>
                  <div style={{ fontWeight: 700, marginTop: "0.25rem" }}>{step.title}</div>
                  <p className="muted small" style={{ margin: "0.35rem 0 0", fontWeight: 400 }}>
                    {step.desc}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 4. Interactive Time-Saving Calculator (No Excel / Manual) */}
      <section className="lp-section white">
        <div className="lp-wrap lp-grid-2" style={{ alignItems: "start" }}>
          <div className="lp-col-5">
            <div className="lp-kicker">{copy.calcKicker}</div>
            <h2 className="lp-h2">{copy.calcTitle}</h2>
            <p className="muted">{copy.calcLead}</p>
          </div>
          <div className="lp-col-7 lp-panel subtle" style={{ display: "grid", gap: "1.25rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1rem" }}>
              <label htmlFor="lp-units-range" style={{ fontWeight: 600 }}>
                {copy.calcUnitsLabel}
              </label>
              <span style={{ fontFamily: "var(--font-editorial)", fontSize: "1.5rem" }}>
                {units} {units === 1 ? copy.calcUnitSingular : copy.calcUnitPlural}
              </span>
            </div>
            <input
              id="lp-units-range"
              type="range"
              min={1}
              max={20}
              value={units}
              onChange={(e) => setUnits(Number(e.target.value))}
              style={{ accentColor: "var(--accent)", padding: 0, border: 0, background: "transparent" }}
            />
            <div className="checks">
              <label className="check">
                <input type="checkbox" checked={optSettlement} onChange={(e) => setOptSettlement(e.target.checked)} /> {copy.calcOptSettlement}
              </label>
              <label className="check">
                <input type="checkbox" checked={optBank} onChange={(e) => setOptBank(e.target.checked)} /> {copy.calcOptBank}
              </label>
              <label className="check">
                <input type="checkbox" checked={optTax} onChange={(e) => setOptTax(e.target.checked)} /> {copy.calcOptTax}
              </label>
            </div>
            <div style={{ display: "grid", gap: "0.75rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border)" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.25rem" }}>
                  <span className="muted">{copy.calcManualLabel}</span>
                  <strong>{copy.calcHoursPerYear.replace("{hours}", String(manualYearHrs))}</strong>
                </div>
                <div className="lp-bar-track">
                  <div className="lp-bar-fill" style={{ width: "100%", background: "#94a3b8" }} />
                </div>
              </div>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", marginBottom: "0.25rem" }}>
                  <span style={{ color: "var(--accent-hover)", fontWeight: 600 }}>{copy.calcAutoLabel}</span>
                  <strong style={{ color: "var(--accent-hover)" }}>{copy.calcHoursPerYear.replace("{hours}", String(autoYearHrs))}</strong>
                </div>
                <div className="lp-bar-track">
                  <div className="lp-bar-fill" style={{ width: `${Math.max(10, (autoYearHrs / manualYearHrs) * 100)}%` }} />
                </div>
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: "1rem", paddingTop: "0.75rem", borderTop: "1px solid var(--border)" }}>
              <div>
                <div className="muted small">{copy.calcSavedLabel}</div>
                <div style={{ fontFamily: "var(--font-editorial)", fontSize: "1.8rem" }}>
                  ca. {savedYearHrs} {copy.calcHoursWord}
                </div>
                <div className="small" style={{ color: "var(--accent-hover)", fontWeight: 600 }}>
                  {copy.calcDaysNote.replace("{days}", fmtNum(savedYearHrs / 8, 1))}
                </div>
              </div>
              <Link href="/register" className="lp-btn-primary">
                {copy.calcCtaPrefix} {units} {units === 1 ? copy.calcUnitSingular : copy.calcUnitPlural} {copy.calcCtaSuffix}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Automated Utility Cost Distribution */}
      <section className="lp-section">
        <div className="lp-wrap">
          <div className="lp-grid-2" style={{ alignItems: "end", marginBottom: "1.75rem" }}>
            <div className="lp-col-7">
              <div className="lp-kicker">{copy.distKicker}</div>
              <h2 className="lp-h2" style={{ marginBottom: 0 }}>
                {copy.distTitle}
              </h2>
            </div>
            <div className="lp-col-5">
              <p className="muted" style={{ margin: 0 }}>
                {copy.distLead}
              </p>
            </div>
          </div>

          <div className="lp-dist-grid">
            <div className="lp-dist-list">
              <div style={{ padding: "0.75rem 1rem", fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--muted)", fontWeight: 700, borderBottom: "1px solid var(--border)" }}>
                {copy.distCostsHeader}
              </div>
              {copy.distCosts.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={c.id === activeCost.id ? "lp-dist-btn active" : "lp-dist-btn"}
                  onClick={() => {
                    setCostId(c.id);
                    setDistKey(c.defaultKey);
                  }}
                >
                  <span>{c.label}</span>
                  <span className="num">{fmtEur(c.amt)}</span>
                </button>
              ))}
            </div>

            <div style={{ padding: "1.5rem" }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
                  {(
                    [
                      ["area", copy.distKeyArea],
                      ["units", copy.distKeyUnits],
                      ["use", copy.distKeyUse],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setDistKey(k)}
                      style={{
                        padding: "0.35rem 0.7rem",
                        fontSize: "0.78rem",
                        background: distKey === k ? "var(--brand-navy)" : "var(--surface)",
                        color: distKey === k ? "#ffffff" : "#475569",
                        borderColor: distKey === k ? "var(--brand-navy)" : "var(--border-strong)",
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="small">
                  {copy.distSumLabel} <strong className="num">{fmtEur(activeCost.amt)}</strong>
                </div>
              </div>

              <div className="lp-stack-bar">
                {DEMO_UNITS.map((u, idx) => (
                  <div
                    key={u.label}
                    className="lp-bar-fill"
                    style={{ width: `${(weights[idx]! / weightSum) * 100}%`, background: STACK_COLORS[idx] }}
                  />
                ))}
              </div>

              <div>
                {DEMO_UNITS.map((u, idx) => {
                  const share = weights[idx]! / weightSum;
                  return (
                    <div
                      key={u.label}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "14px 1fr auto auto auto",
                        gap: "0.9rem",
                        alignItems: "center",
                        padding: "0.6rem 0",
                        borderBottom: "1px solid var(--border)",
                        fontSize: "0.88rem",
                      }}
                    >
                      <span style={{ width: 12, height: 12, background: STACK_COLORS[idx], display: "inline-block" }} />
                      <span style={{ fontWeight: 500 }}>{u.label}</span>
                      <span className="muted small num">
                        {distKey === "area" ? `${fmtNum(u.area, 1)} m²` : distKey === "units" ? `1 ${copy.distUnitWord}` : `${fmtNum(u.use)} kWh`}
                      </span>
                      <span className="muted small num">{fmtNum(share * 100, 1)} %</span>
                      <strong className="num">{fmtEur(activeCost.amt * share)}</strong>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. Positioning Against Accounting & Tax Software */}
      <section className="lp-section white">
        <div className="lp-wrap">
          <div className="lp-kicker">{copy.compareKicker}</div>
          <h2 className="lp-h2" style={{ maxWidth: "44rem", marginBottom: "1.75rem" }}>
            {copy.compareTitle}
          </h2>
          <div className="lp-compare-grid">
            {copy.compareCols.map((col, idx) => (
              <div key={col.kicker} className="lp-compare-col">
                <div style={{ fontSize: "0.72rem", textTransform: "uppercase", letterSpacing: "0.1em", fontWeight: 700, color: idx === 2 ? "var(--accent-hover)" : "var(--muted)" }}>
                  {col.kicker}
                </div>
                <h3 style={{ marginTop: "0.5rem" }}>{col.title}</h3>
                <p className="small" style={{ color: idx === 2 ? "var(--text)" : "#475569", margin: 0 }}>
                  {col.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 7. FAQ (8 Practical Questions) + Final CTA */}
      <section className="lp-section" style={{ borderBottom: 0 }}>
        <div className="lp-wrap" style={{ display: "grid", gap: "3.5rem" }}>
          <div className="lp-grid-2" style={{ alignItems: "start" }}>
            <div className="lp-col-4">
              <div className="lp-kicker muted-k">{copy.faqKicker}</div>
              <h2 className="lp-h2">{copy.faqTitle}</h2>
            </div>
            <div className="lp-col-8 lp-faq">
              {copy.faqs.map((item, idx) => (
                <details key={item.q} open={idx === 0}>
                  <summary>
                    <span>{item.q}</span>
                    <span className="muted">+</span>
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>

          <div className="lp-panel" style={{ borderColor: "rgba(0, 155, 194, 0.35)", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "1.5rem" }}>
            <div style={{ maxWidth: "36rem" }}>
              <div className="lp-kicker">{copy.finalKicker}</div>
              <h2 className="lp-h2" style={{ marginBottom: 0 }}>
                {copy.finalTitle}
              </h2>
            </div>
            <div className="lp-cta-row">
              <Link href="/register" className="lp-btn-primary">
                {copy.register} →
              </Link>
              <Link href="/login" className="lp-btn-secondary">
                {copy.login}
              </Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-inner">
          <div style={{ display: "flex", alignItems: "center", gap: "0.65rem" }}>
            <BrandMark size={24} />
            <BrandWordmark />
            <span>· {copy.footerTagline}</span>
          </div>
          <Link href="/login" style={{ fontWeight: 600 }}>
            {copy.login} →
          </Link>
        </div>
      </footer>
    </div>
  );
}
