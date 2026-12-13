/** Charge kinds and unit usages as stored in the database (see @hv/contracts). */
export type ChargeKind = "base_rent" | "operating_cost_advance" | "heating_cost_advance" | "settlement_balance";
export type UnitUsage = "apartment" | "garage" | "other";

/**
 * Which account a business event books to, as codes of the SKR 04 rental
 * chart (packages/db/src/charts/skr04.ts). Not yet reviewed by a tax adviser,
 * see docs/BACKLOG.md.
 */
export const POSTING_ACCOUNTS = {
  bank: "180000",
  /** Expenses paid from the landlord's private money. */
  privateContribution: "218000",
  /** Payments not allocated to a charge: owed back to the tenant or kept for later charges. */
  tenantCredit: "350000",
  /** Tenant security deposits received (liability, including credited deposit interest). */
  tenantDeposit: "355000",
  /** Non-cash building depreciation (AfA, § 7 EStG). */
  depreciation: "622100",
  /** Deductible loan interest (§ 9 Abs. 1 Satz 3 Nr. 1 EStG). */
  loanInterest: "730000",
  /** Non-deductible loan principal repayment (reduces liabilities, excluded from Anlage V). */
  loanPrincipal: "350000",
  income: {
    // Base rent of an apartment; garages and other rooms see BASE_RENT_ACCOUNT.
    base_rent: "410500",
    operating_cost_advance: "410800",
    heating_cost_advance: "410800",
    settlement_balance: "410850",
  } satisfies Record<ChargeKind, string>,
} as const;

/** Base rent by what the unit is let as (SKR 04 rental chart, VAT-exempt letting). */
export const BASE_RENT_ACCOUNT: Record<UnitUsage, string> = { apartment: "410500", garage: "410690", other: "410600" };

/** Income account of a charge for a unit with the given usage. */
export function incomeAccount(kind: ChargeKind, usage: UnitUsage): string {
  return kind === "base_rent" ? BASE_RENT_ACCOUNT[usage] : POSTING_ACCOUNTS.income[kind];
}

/** Every account a rent payment can be booked to as income. */
export const INCOME_ACCOUNTS: readonly string[] = [...new Set([...Object.values(POSTING_ACCOUNTS.income), ...Object.values(BASE_RENT_ACCOUNT)])];

/**
 * Account a refund of a settlement credit books to: it reduces the income
 * from settlement payments (§ 21 EStG statement, see chart-of-accounts.md).
 */
export const SETTLEMENT_REFUND_ACCOUNT = "410850";

/** Expense accounts that are not paid in cash and therefore cannot be used for an expense. */
export const NON_CASH_EXPENSE_ACCOUNTS: readonly string[] = ["622100"];

/** Accounts a bank transaction cannot be booked to directly: bank, tenant receivables, and non-cash depreciation. */
export const NOT_FOR_OTHER_BOOKINGS: readonly string[] = ["180000", "120000", ...NON_CASH_EXPENSE_ACCOUNTS];

/** Journal entry descriptions are keys the interface translates, never sentences. */
export const ENTRY_DESCRIPTION = {
  payment: "rent_payment",
  paymentReversal: "rent_payment_reversal",
  expense: "expense",
  expenseReversal: "expense_reversal",
  creditApplied: "tenant_credit_applied",
  /** Credit freed when a charge was lowered after it was paid. */
  creditReleased: "tenant_credit_released",
  creditApplicationReversal: "tenant_credit_applied_reversal",
  creditRefund: "tenant_credit_refund",
  creditRefundReversal: "tenant_credit_refund_reversal",
  otherBooking: "bank_booking",
  otherBookingReversal: "bank_booking_reversal",
  depositInterest: "deposit_interest",
  depositInterestReversal: "deposit_interest_reversal",
  depreciation: "depreciation",
  depreciationReversal: "depreciation_reversal",
  loanRepayment: "loan_repayment",
  loanRepaymentReversal: "loan_repayment_reversal",
} as const;
