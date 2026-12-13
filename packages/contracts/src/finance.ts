import { z } from "zod";
import { centsSchema, idSchema, isoDateSchema, type ChargeKind, type RentComponentKind } from "./master-data.js";
import { ibanSchema } from "./organization.js";

/** Calendar month YYYY-MM (years 1900–2199). */
export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    return year >= 1900 && year <= 2199;
  });

// --- Rent charges ---

export const chargeGenerateSchema = z.object({ month: monthSchema });

export interface RentCharge {
  readonly id: string;
  readonly tenancyId: string;
  /** Month the charge is for, YYYY-MM. */
  readonly month: string;
  readonly kind: ChargeKind;
  readonly amountCents: number;
  readonly dueDate: string;
  readonly cancelled: boolean;
  /** Amount not yet covered by payments; 0 for a cancelled charge. */
  readonly openCents: number;
}

// --- Payments ---

const positiveCents = centsSchema.min(1);

export const paymentInputSchema = z
  .object({
    tenancyId: idSchema,
    receivedOn: isoDateSchema,
    amountCents: positiveCents,
    reference: z.string().trim().min(1).max(500).nullish(),
    /** Omit to cover the oldest open charges first. */
    allocations: z.array(z.object({ chargeId: idSchema, amountCents: positiveCents })).max(500).optional(),
  })
  .refine((p) => !p.allocations || new Set(p.allocations.map((a) => a.chargeId)).size === p.allocations.length, {
    path: ["allocations"],
  })
  .refine((p) => !p.allocations || p.allocations.reduce((sum, a) => sum + a.amountCents, 0) <= p.amountCents, {
    path: ["allocations"],
  });

export const paymentReverseSchema = z.object({ bookingDate: isoDateSchema });

export interface Payment {
  readonly id: string;
  readonly tenancyId: string;
  readonly receivedOn: string;
  readonly amountCents: number;
  readonly reference: string | null;
  readonly allocations: readonly { chargeId: string; amountCents: number }[];
  /** Part of the payment not allocated to a charge: credit of the tenancy. */
  readonly unallocatedCents: number;
  readonly reversed: boolean;
  /** Bank transaction the payment was booked from, if any. */
  readonly bankTransactionId: string | null;
}

export interface TenancyBalance {
  readonly tenancyId: string;
  /** Sum of all charges that are not cancelled. */
  readonly chargedCents: number;
  /** Sum of all payments that are not reversed. */
  readonly paidCents: number;
  /** Charges not yet covered. */
  readonly openCents: number;
  /** Payments not yet allocated, less what was paid back. */
  readonly creditCents: number;
}

// --- Bank import ---

/** Size limit of an uploaded statement in characters. */
export const BANK_STATEMENT_MAX_LENGTH = 1_500_000;

export const csvColumnRefSchema = z.union([z.number().int().min(0).max(200), z.string().trim().min(1).max(120)]);

export const csvBankMappingSchema = z.object({
  delimiter: z.enum([";", ",", "\t"]).default(";"),
  decimalSeparator: z.enum([",", "."]).default(","),
  dateFormat: z.enum(["de", "iso"]).default("de"),
  hasHeader: z.boolean().default(true),
  skipRows: z.number().int().min(0).max(50).default(0),
  columns: z.object({
    bookingDate: csvColumnRefSchema,
    valueDate: csvColumnRefSchema.optional(),
    amount: csvColumnRefSchema,
    creditDebit: csvColumnRefSchema.optional(),
    counterpartyName: csvColumnRefSchema.optional(),
    counterpartyIban: csvColumnRefSchema.optional(),
    remittanceInfo: z.union([csvColumnRefSchema, z.array(csvColumnRefSchema).min(1).max(10)]).optional(),
    currency: csvColumnRefSchema.optional(),
    status: csvColumnRefSchema.optional(),
  }),
});

export type CsvBankMappingInput = z.infer<typeof csvBankMappingSchema>;

export const bankImportSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("camt053"),
    content: z.string().min(1).max(BANK_STATEMENT_MAX_LENGTH),
  }),
  z.object({
    format: z.literal("csv"),
    iban: ibanSchema,
    content: z.string().min(1).max(BANK_STATEMENT_MAX_LENGTH),
    mapping: csvBankMappingSchema,
  }),
]);

export type BankImportInput = z.infer<typeof bankImportSchema>;

export interface BankReconciliationAccount {
  readonly iban: string;
  readonly importedTotalCents: number;
  readonly bookedCount: number;
  readonly bookedCents: number;
  readonly openCount: number;
  readonly openCents: number;
  readonly ignoredCount: number;
  readonly ignoredCents: number;
  readonly lastBookingDate: string | null;
}

export interface BankReconciliation {
  /** Net balance of ledger bank account 180000. */
  readonly ledgerBankBalanceCents: number;
  /** Sum of all imported bank transactions across all imported IBANs. */
  readonly importedTotalCents: number;
  /** Sum of imported transactions currently booked to the ledger. */
  readonly bookedImportedCents: number;
  readonly bookedCount: number;
  /** Sum and count of open (unbooked, not ignored) imported transactions. */
  readonly openImportedCents: number;
  readonly openCount: number;
  /** Sum and count of ignored imported transactions. */
  readonly ignoredImportedCents: number;
  readonly ignoredCount: number;
  /** Net ledger postings on 180000 not linked to an imported bank transaction. */
  readonly manualLedgerBankCents: number;
  /** ledgerBankBalanceCents - importedTotalCents. */
  readonly differenceCents: number;
  readonly accounts: readonly BankReconciliationAccount[];
}

export interface BankImportResult {
  readonly accounts: readonly {
    readonly iban: string;
    readonly imported: number;
    /** Transactions that were imported before and were left as they are. */
    readonly duplicates: number;
    /** Entries that are not booked or not in euro. */
    readonly skipped: number;
  }[];
}

export const MATCH_REASONS = ["known_iban", "amount_matches", "name_matches"] as const;
export type MatchReason = (typeof MATCH_REASONS)[number];

export interface MatchSuggestion {
  readonly tenancyId: string;
  readonly score: number;
  readonly reasons: readonly MatchReason[];
}

export interface BankTransactionView {
  readonly id: string;
  readonly iban: string;
  readonly bookingDate: string;
  readonly valueDate: string | null;
  /** Positive = incoming, negative = outgoing. */
  readonly amountCents: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly remittanceInfo: string;
  readonly status: "open" | "booked" | "ignored";
  /** Rent payment booking an incoming transaction. */
  readonly paymentId: string | null;
  /** Expense booking an outgoing transaction. */
  readonly expenseId: string | null;
  /** Money paid back to a tenant. */
  readonly refundId: string | null;
  /** Booked directly to an account. */
  readonly otherBookingId: string | null;
  /** Tenancies the transaction probably belongs to, best first. Only for open incoming transactions. */
  readonly suggestions: readonly MatchSuggestion[];
}

export const bankTransactionBookSchema = z
  .object({
    tenancyId: idSchema,
    allocations: z.array(z.object({ chargeId: idSchema, amountCents: positiveCents })).max(500).optional(),
  })
  .refine((p) => !p.allocations || new Set(p.allocations.map((a) => a.chargeId)).size === p.allocations.length, { path: ["allocations"] });

export const bankTransactionIgnoreSchema = z.object({ ignored: z.boolean() });

// --- Chart of accounts and expenses ---

export interface Account {
  /** Six-digit account number of the chart. */
  readonly code: string;
  readonly name: string;
  readonly type: "asset" | "liability" | "equity" | "income" | "expense";
  /** True for expense accounts that cash payments may book to. */
  readonly forExpenses: boolean;
}

/** Categories of § 2 BetrKV, the same keys as in the settlement engine. */
export const OPERATING_COST_CATEGORY_KEYS = [
  "public_charges",
  "water_supply",
  "drainage",
  "heating",
  "hot_water",
  "combined_heating_hot_water",
  "lift",
  "street_cleaning_waste",
  "building_cleaning_pest_control",
  "garden",
  "lighting",
  "chimney_cleaning",
  "insurance",
  "caretaker",
  "antenna_broadband",
  "laundry_facilities",
  "other",
] as const;
export type OperatingCostCategoryKey = (typeof OPERATING_COST_CATEGORY_KEYS)[number];

export const expenseLineSchema = z
  .object({
    accountCode: z.string().regex(/^\d{6}$/),
    propertyId: idSchema,
    amountCents: positiveCents,
    /** Set when the line may go into an operating cost settlement. */
    operatingCostCategory: z.enum(OPERATING_COST_CATEGORY_KEYS).nullish(),
    /** Optional labour share qualifying for § 35a (2) EStG (household-related services). */
    section35aHouseholdCents: centsSchema.default(0),
    /** Optional labour share qualifying for § 35a (3) EStG (craftsman services). */
    section35aCraftsmanCents: centsSchema.default(0),
    /** Optional service period covered by this expense line (for service-period settlement). */
    servicePeriodFrom: isoDateSchema.nullish(),
    servicePeriodTo: isoDateSchema.nullish(),
  })
  .refine((line) => line.section35aHouseholdCents + line.section35aCraftsmanCents <= line.amountCents, {
    path: ["section35aHouseholdCents"],
  })
  .refine((line) => Boolean(line.servicePeriodFrom) === Boolean(line.servicePeriodTo) && (!line.servicePeriodFrom || line.servicePeriodFrom <= line.servicePeriodTo!), {
    path: ["servicePeriodTo"],
  });

const expenseDetails = {
  vendor: z.string().trim().min(1).max(200).nullish(),
  description: z.string().trim().min(1).max(500).nullish(),
  lines: z.array(expenseLineSchema).min(1).max(50),
};

export const expenseInputSchema = z.object({
  paidOn: isoDateSchema,
  paidFrom: z.enum(["bank", "private"]),
  ...expenseDetails,
});

/** Booking an outgoing bank transaction: amount and date come from the transaction. */
export const bankTransactionExpenseSchema = z.object(expenseDetails);

export const expenseReverseSchema = z.object({ bookingDate: isoDateSchema });

export interface ExpenseLine {
  readonly accountCode: string;
  readonly propertyId: string;
  readonly amountCents: number;
  readonly operatingCostCategory: OperatingCostCategoryKey | null;
  readonly section35aHouseholdCents: number;
  readonly section35aCraftsmanCents: number;
  readonly servicePeriodFrom?: string;
  readonly servicePeriodTo?: string;
}

export interface Expense {
  readonly id: string;
  readonly paidOn: string;
  readonly amountCents: number;
  readonly paidFrom: "bank" | "private";
  readonly vendor: string | null;
  readonly description: string | null;
  readonly bankTransactionId: string | null;
  readonly reversed: boolean;
  readonly lines: readonly ExpenseLine[];
}

// --- Depreciation (AfA, account 622100) and loan repayments (interest 730000 + principal 350000) ---

export const depreciationInputSchema = z.object({
  propertyId: idSchema,
  bookingDate: isoDateSchema,
  amountCents: positiveCents,
  description: z.string().trim().min(1).max(500).nullish(),
});
export type DepreciationInput = z.infer<typeof depreciationInputSchema>;

export interface DepreciationEntry {
  readonly id: string;
  readonly propertyId: string;
  readonly bookingDate: string;
  readonly amountCents: number;
  readonly reversed: boolean;
}

export const loanRepaymentInputSchema = z
  .object({
    propertyId: idSchema,
    paidOn: isoDateSchema,
    paidFrom: z.enum(["bank", "private"]),
    interestCents: centsSchema,
    principalCents: centsSchema,
    description: z.string().trim().min(1).max(500).nullish(),
  })
  .refine((v) => v.interestCents + v.principalCents > 0, { path: ["interestCents"] });
export type LoanRepaymentInput = z.infer<typeof loanRepaymentInputSchema>;

export const bankTransactionLoanSchema = z
  .object({
    propertyId: idSchema,
    interestCents: centsSchema,
    principalCents: centsSchema,
    description: z.string().trim().min(1).max(500).nullish(),
  })
  .refine((v) => v.interestCents + v.principalCents > 0, { path: ["interestCents"] });
export type BankTransactionLoanInput = z.infer<typeof bankTransactionLoanSchema>;

export interface LoanRepaymentEntry {
  readonly id: string;
  readonly propertyId: string;
  readonly paidOn: string;
  readonly paidFrom: "bank" | "private";
  readonly interestCents: number;
  readonly principalCents: number;
  readonly totalCents: number;
  readonly reversed: boolean;
}

// --- Payment reminders & dunning history ---

export const DUNNING_LEVELS = [1, 2, 3] as const;
export type DunningLevel = (typeof DUNNING_LEVELS)[number];

export const paymentReminderInputSchema = z
  .object({
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
    issuedOn: isoDateSchema,
    payUntil: isoDateSchema,
    feeCents: centsSchema.default(0),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .refine((v) => v.payUntil >= v.issuedOn, { path: ["payUntil"] });
export type PaymentReminderInput = z.infer<typeof paymentReminderInputSchema>;

export interface PaymentReminderItem {
  readonly chargeId: string;
  readonly dueDate: string;
  readonly kind: ChargeKind;
  readonly month: string;
  readonly amountCents: number;
}

export interface PaymentReminderRecord {
  readonly id: string;
  readonly tenancyId: string;
  readonly level: DunningLevel;
  readonly issuedOn: string;
  readonly payUntil: string;
  readonly feeCents: number;
  readonly totalOpenCents: number;
  readonly items: readonly PaymentReminderItem[];
  readonly note: string | null;
  readonly createdAt: string;
}

// --- Income and expenses per property ---

export const incomeStatementQuerySchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((q) => q.from <= q.to, { path: ["to"] });

export interface IncomeStatement {
  readonly from: string;
  readonly to: string;
  readonly properties: readonly {
    /** Null for bookings without a property. */
    readonly propertyId: string | null;
    readonly accounts: readonly { readonly code: string; readonly type: "income" | "expense"; readonly amountCents: number }[];
    readonly incomeCents: number;
    readonly expenseCents: number;
    /** Income minus expenses. */
    readonly resultCents: number;
  }[];
}

// --- Tenant credit ---

export const applyCreditSchema = z.object({ bookingDate: isoDateSchema });

export const CREDIT_REFUND_REASONS = ["overpayment", "settlement"] as const;
export type CreditRefundReason = (typeof CREDIT_REFUND_REASONS)[number];

/**
 * Paying money back to a tenant. For an overpayment the amount is chosen; for
 * a settlement credit it is the credit of that settlement and can be left out.
 */
export const creditRefundSchema = z
  .object({
    reason: z.enum(CREDIT_REFUND_REASONS),
    settlementId: idSchema.nullish(),
    amountCents: positiveCents.nullish(),
    paidOn: isoDateSchema,
  })
  .refine((r) => (r.reason === "settlement") === Boolean(r.settlementId), { path: ["settlementId"] })
  .refine((r) => r.reason === "settlement" || Boolean(r.amountCents), { path: ["amountCents"] });

export const bankTransactionRefundSchema = z
  .object({ tenancyId: idSchema, reason: z.enum(CREDIT_REFUND_REASONS), settlementId: idSchema.nullish() })
  .refine((r) => (r.reason === "settlement") === Boolean(r.settlementId), { path: ["settlementId"] });

export interface CreditRefund {
  readonly id: string;
  readonly tenancyId: string;
  readonly reason: CreditRefundReason;
  readonly settlementId: string | null;
  readonly amountCents: number;
  readonly paidOn: string;
  readonly bankTransactionId: string | null;
  readonly reversed: boolean;
}

/** Books a bank transaction to an account directly: a deposit, a refund, a private transfer. */
export const bankTransactionOtherSchema = z.object({
  accountCode: z.string().regex(/^\d{6}$/),
  propertyId: idSchema.nullish(),
  description: z.string().trim().min(1).max(500).nullish(),
});

// --- Deadlines ---

export type Deadline =
  | {
      readonly kind: "settlement_due";
      readonly date: string;
      readonly propertyId: string;
      /** Calendar year to settle; the overview assumes calendar-year periods. */
      readonly year: number;
    }
  | { readonly kind: "tenancy_end"; readonly date: string; readonly tenancyId: string }
  | { readonly kind: "rent_change"; readonly date: string; readonly tenancyId: string; readonly component: RentComponentKind; readonly amountCents: number };
