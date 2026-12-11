import { z } from "zod";
import type { OperatingCostCategoryKey } from "./finance.js";
import { idSchema } from "./master-data.js";

/** Query parameters for annual tax reports (§ 21 EStG / Anlage V and § 35a EStG). */
export const taxYearQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  propertyId: idSchema.optional(),
});
export type TaxYearQuery = z.infer<typeof taxYearQuerySchema>;

/** Lines of the § 21 EStG / Anlage V summary derived from DATEV SKR 04 rental accounts. */
export const ANLAGE_V_LINE_KEYS = [
  "rent_apartments",
  "rent_other_rooms",
  "rent_garages",
  "rent_prior_years",
  "operating_cost_advances",
  "operating_cost_settlements",
  "unallocated_tenant_credit",
  "depreciation",
  "loan_interest",
  "maintenance",
  "allocated_operating_costs",
  "administration_and_other",
] as const;
export type AnlageVLineKey = (typeof ANLAGE_V_LINE_KEYS)[number];

export type AnlageVAdjustment =
  | "none"
  | "turn_of_year_in"
  | "turn_of_year_out"
  | "tenant_credit_received"
  | "tenant_credit_applied_or_refunded";

export interface AnlageVEntry {
  readonly bookingDate: string;
  readonly effectiveDate: string;
  readonly accountCode: string;
  readonly lineKey: AnlageVLineKey;
  readonly type: "income" | "expense";
  /** Positive adds to the line total (income or expense), negative reduces it. */
  readonly amountCents: number;
  readonly description: string;
  readonly adjustment: AnlageVAdjustment;
  readonly entryId: string | null;
}

export interface AnlageVLineSummary {
  readonly lineKey: AnlageVLineKey;
  readonly type: "income" | "expense";
  readonly accounts: readonly string[];
  readonly amountCents: number;
  readonly entryCount: number;
}

export interface AnlageVPropertyReport {
  /** Null for bookings without a property cost centre. */
  readonly propertyId: string | null;
  readonly lines: readonly AnlageVLineSummary[];
  readonly entries: readonly AnlageVEntry[];
  readonly incomeCents: number;
  readonly expenseCents: number;
  /** Income minus expenses (Überschuss der Einnahmen über die Werbungskosten). */
  readonly resultCents: number;
}

export interface AnlageVReport {
  readonly year: number;
  readonly rules: {
    /** § 11 (1) sentence 2 EStG window in days around 1 January (review-tax-adviser.md T2). */
    readonly turnOfYearWindowDays: 10;
    /** Unrefunded tenant credit counted in year of receipt (review-tax-adviser.md T4 Proposal C). */
    readonly tenantCreditMode: "receipt_year_unrefunded";
    /** False until a tax adviser has reviewed the rules. */
    readonly reviewed: false;
  };
  readonly properties: readonly AnlageVPropertyReport[];
  readonly totalIncomeCents: number;
  readonly totalExpenseCents: number;
  readonly totalResultCents: number;
}

export interface Section35aExpenseItem {
  readonly expenseId: string;
  readonly paidOn: string;
  readonly vendor: string | null;
  readonly description: string | null;
  readonly accountCode: string;
  readonly operatingCostCategory: OperatingCostCategoryKey | null;
  readonly amountCents: number;
  readonly householdCents: number;
  readonly craftsmanCents: number;
}

export interface Section35aTenancyShare {
  readonly settlementId: string;
  readonly from: string;
  readonly to: string;
  readonly tenancyId: string;
  readonly householdCents: number;
  readonly craftsmanCents: number;
}

export interface Section35aPropertyReport {
  readonly propertyId: string;
  readonly totalHouseholdCents: number;
  readonly totalCraftsmanCents: number;
  readonly expenses: readonly Section35aExpenseItem[];
  readonly tenancyShares: readonly Section35aTenancyShare[];
}

export interface Section35aReport {
  readonly year: number;
  readonly properties: readonly Section35aPropertyReport[];
}
