export type IconName =
  | "dashboard"
  | "building"
  | "users"
  | "contract"
  | "wallet"
  | "bank"
  | "receipt"
  | "calculator"
  | "calendar"
  | "chart"
  | "settings"
  | "plus"
  | "check"
  | "alert";

const PATHS: Record<IconName, string> = {
  dashboard: "M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z",
  building: "M4 21V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v16M2 21h20M8 8h2M12 8h2M8 12h2M12 12h2M9 21v-4h4v4M16 11h3a1 1 0 0 1 1 1v9",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  contract: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5",
  wallet: "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM16 12h5",
  bank: "M3 10h18M5 10v8M10 10v8M14 10v8M19 10v8M2 18h20M12 3l10 5H2z",
  receipt: "M5 3v18l2.5-1.5L10 21l2-1.5L14 21l2.5-1.5L19 21V3l-2.5 1.5L14 3l-2 1.5L10 3 7.5 4.5zM8 9h8M8 13h6",
  calculator: "M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 7h8M8 12h1M12 12h1M16 12h1M8 16h1M12 16h1M16 16h1",
  calendar: "M4 6h16a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM8 3v4M16 3v4M3 10h18",
  chart: "M4 20h16M7 16v-5M12 16V7M17 16v-8",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  plus: "M12 5v14M5 12h14",
  check: "M5 13l4 4L19 7",
  alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
};

/** UnitWerk brand mark: geometric UW building silhouette in Navy and Cyan. */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className ? `brand-svg ${className}` : "brand-svg"}
    >
      <path
        d="M4 10.4L8.8 7.6V19.6C8.8 21 9.8 21.8 11 21.8C12.3 21.8 13.2 21 13.2 19.6V13.2L16.8 11.2V20.2C16.8 23.8 14.2 26.4 10.8 26.4C6.8 26.4 4 23.7 4 19.6V10.4Z"
        fill="var(--brand-navy, #13294B)"
      />
      <path d="M10.4 9L16 5.2V18L10.4 14.8V9Z" fill="var(--brand-navy, #13294B)" />
      <path d="M16 5.2L21.2 8.8V18.8L16 21.8V5.2Z" fill="var(--brand-cyan, #00A6CE)" />
      <rect x="17.3" y="9.2" width="1.6" height="1.9" rx="0.25" fill="#FFFFFF" />
      <rect x="17.3" y="12.2" width="1.6" height="1.9" rx="0.25" fill="#FFFFFF" />
      <path
        d="M28 10.4L23.2 7.6V19.6C23.2 21 22.2 21.8 21 21.8C19.7 21.8 18.8 21 18.8 19.6V15.2L15.2 17.2V20.2C15.2 23.8 17.8 26.4 21.2 26.4C25.2 26.4 28 23.7 28 19.6V10.4Z"
        fill="var(--accent, #009BC2)"
      />
      <path d="M6.4 14.4L12.8 11.2L18.4 14.4L25.6 18.4" stroke="#5ECAE6" strokeWidth="1.15" strokeLinecap="round" />
      <circle cx="6.4" cy="14.4" r="1.4" fill="var(--brand-cyan, #00A6CE)" />
      <circle cx="25.6" cy="18.4" r="1.4" fill="#FFFFFF" stroke="var(--accent, #009BC2)" strokeWidth="1" />
    </svg>
  );
}

/** Minimal inline stroke icon; decorative by default so screen readers skip it. */
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ? `icon ${className}` : "icon"}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
