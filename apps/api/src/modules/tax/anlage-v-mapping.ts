import { ANLAGE_V_LINE_KEYS, type AnlageVLineKey, type AnlageVReport } from "@hv/contracts";

export interface AnlageVAccountMapping {
  readonly lineKey: AnlageVLineKey;
  readonly type: "income" | "expense";
}

/**
 * Maps every income and expense account of SKR 04 "Vermietung und Verpachtung"
 * (packages/db/src/charts/skr04.ts) to its § 21 EStG / Anlage V line.
 * Not yet reviewed by a tax adviser (review-tax-adviser.md T8).
 */
export const ANLAGE_V_ACCOUNT_MAP: Readonly<Record<string, AnlageVAccountMapping>> = {
  // Income
  "400300": { lineKey: "rent_prior_years", type: "income" },
  "410500": { lineKey: "rent_apartments", type: "income" },
  "410600": { lineKey: "rent_other_rooms", type: "income" },
  "410690": { lineKey: "rent_garages", type: "income" },
  "410800": { lineKey: "operating_cost_advances", type: "income" },
  "410850": { lineKey: "operating_cost_settlements", type: "income" },
  // Expenses
  "622100": { lineKey: "depreciation", type: "expense" },
  "630300": { lineKey: "allocated_operating_costs", type: "expense" },
  "632000": { lineKey: "allocated_operating_costs", type: "expense" },
  "632100": { lineKey: "allocated_operating_costs", type: "expense" },
  "632200": { lineKey: "allocated_operating_costs", type: "expense" },
  "632500": { lineKey: "allocated_operating_costs", type: "expense" },
  "632600": { lineKey: "allocated_operating_costs", type: "expense" },
  "632700": { lineKey: "allocated_operating_costs", type: "expense" },
  "632800": { lineKey: "allocated_operating_costs", type: "expense" },
  "633000": { lineKey: "allocated_operating_costs", type: "expense" },
  "640000": { lineKey: "allocated_operating_costs", type: "expense" },
  "643000": { lineKey: "allocated_operating_costs", type: "expense" },
  "643100": { lineKey: "allocated_operating_costs", type: "expense" },
  "643200": { lineKey: "allocated_operating_costs", type: "expense" },
  "645000": { lineKey: "maintenance", type: "expense" },
  "647000": { lineKey: "allocated_operating_costs", type: "expense" },
  "685100": { lineKey: "allocated_operating_costs", type: "expense" },
  "685500": { lineKey: "administration_and_other", type: "expense" },
  "685900": { lineKey: "allocated_operating_costs", type: "expense" },
  "699200": { lineKey: "administration_and_other", type: "expense" },
  "730000": { lineKey: "loan_interest", type: "expense" },
  "768000": { lineKey: "allocated_operating_costs", type: "expense" },
};

export function lineOrder(key: AnlageVLineKey): number {
  return ANLAGE_V_LINE_KEYS.indexOf(key);
}

/** Formats cents as decimal euros with a dot (machine-readable) without floats. */
function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Escapes a CSV text cell and neutralizes spreadsheet formula prefixes. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Formats an Anlage V report as semicolon-separated UTF-8 CSV with BOM for
 * spreadsheet and tax-adviser tools. Includes summary lines and itemized entries.
 */
export function formatAnlageVCsv(report: AnlageVReport, propertyNames: ReadonlyMap<string, string>): string {
  const rows: string[] = [
    ["section", "year", "property", "line_key", "type", "account_code", "booking_date", "effective_date", "adjustment", "description", "amount_eur"].join(";"),
  ];
  for (const prop of report.properties) {
    const propName = prop.propertyId ? (propertyNames.get(prop.propertyId) ?? prop.propertyId) : "";
    for (const line of prop.lines) {
      rows.push(
        [
          "summary",
          String(report.year),
          csvCell(propName),
          line.lineKey,
          line.type,
          csvCell(line.accounts.join(",")),
          "",
          "",
          "",
          "",
          formatCents(line.amountCents),
        ].join(";"),
      );
    }
    for (const entry of prop.entries) {
      rows.push(
        [
          "entry",
          String(report.year),
          csvCell(propName),
          entry.lineKey,
          entry.type,
          entry.accountCode,
          entry.bookingDate,
          entry.effectiveDate,
          entry.adjustment,
          csvCell(entry.description),
          formatCents(entry.amountCents),
        ].join(";"),
      );
    }
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}
