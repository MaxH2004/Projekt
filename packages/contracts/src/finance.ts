import { z } from "zod";
import { idSchema, isoDateSchema, RENT_COMPONENT_KINDS, type RentComponentKind } from "./master-data.js";

/** IBAN in any spacing and case; returned upper case without spaces, checksum verified (ISO 13616, mod 97). */
export const ibanSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, "").toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/))
  .refine(isValidIbanChecksum);

export function isValidIbanChecksum(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/** Calendar month as YYYY-MM. */
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

// --- Rent charges and open items ---

export const chargeGenerationSchema = z.object({ month: monthSchema });
export interface ChargeGenerationResult {
  /** Charge rows written: new charges and corrections. */
  readonly created: number;
}

/** What a tenancy owes for one month and rent component, after corrections, and how much of it is paid. */
export interface RentItem {
  readonly tenancyId: string;
  /** YYYY-MM */
  readonly month: string;
  readonly kind: RentComponentKind;
  readonly owedCents: number;
  readonly paidCents: number;
  readonly openCents: number;
}

export interface TenancyBalance {
  readonly tenancyId: string;
  readonly owedCents: number;
  readonly paidCents: number;
  readonly openCents: number;
  /** Money received and not yet needed for any charge. */
  readonly creditCents: number;
}

// --- Chart of accounts ---

export interface LedgerAccount {
  readonly code: string;
  readonly name: string;
  readonly type: "asset" | "liability" | "equity" | "income" | "expense";
}

// --- Bank accounts and transactions ---

export const bankAccountInputSchema = z.object({ name: z.string().trim().min(1).max(200), iban: ibanSchema });
export interface BankAccount {
  readonly id: string;
  readonly name: string;
  readonly iban: string;
}

export const BANK_FILE_FORMATS = ["camt053"] as const;
/** The statement file as text. At most about 5 MB. */
export const bankImportSchema = z.object({ format: z.enum(BANK_FILE_FORMATS), content: z.string().min(1).max(5_000_000) });
export interface BankImportResult {
  readonly imported: number;
  /** Transactions that were already imported before. */
  readonly skipped: number;
}

export interface BankTransactionView {
  readonly id: string;
  readonly bankAccountId: string;
  readonly bookingDate: string;
  readonly valueDate: string | null;
  /** Positive = incoming, negative = outgoing. */
  readonly amountCents: number;
  readonly counterpartyName: string | null;
  readonly counterpartyIban: string | null;
  readonly remittanceInfo: string;
  /** The active assignment: to a tenancy (rent payment) or to an account; null while unassigned. */
  readonly assignment: {
    readonly id: string;
    readonly tenancyId: string | null;
    readonly accountCode: string | null;
    readonly propertyId: string | null;
    readonly journalEntryId: string;
  } | null;
  /** For an unassigned transaction: the tenancy that earlier payments from the same IBAN were assigned to, if exactly one. */
  readonly suggestedTenancyId: string | null;
}

export const BANK_TRANSACTION_STATUSES = ["unassigned", "assigned"] as const;
export const bankTransactionQuerySchema = z.object({
  bankAccountId: idSchema.optional(),
  status: z.enum(BANK_TRANSACTION_STATUSES).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});

const itemMoveSchema = z.object({ month: monthSchema, kind: z.enum(RENT_COMPONENT_KINDS), amountCents: z.number().int().min(1).max(100_000_000_000) });

/**
 * An incoming transaction is a payment; `designation` is what the tenant said it is for (§ 366 BGB),
 * without it the oldest items are paid first. An outgoing transaction is a refund of the tenancy's credit
 * and takes no designation.
 */
export const assignTransactionSchema = z.object({ tenancyId: idSchema, designation: z.array(itemMoveSchema).min(1).max(120).optional() });
export interface PaymentAssignment {
  readonly assignmentId: string;
  readonly transactionId: string;
  readonly tenancyId: string;
  readonly journalEntryId: string;
  readonly allocations: readonly { readonly month: string; readonly kind: RentComponentKind; readonly amountCents: number }[];
  /** Part of the payment kept as the tenancy's credit. */
  readonly creditCents: number;
}

/** Posts a transaction that is not a rent payment to an account of the chart, e.g. an expense. */
export const postTransactionSchema = z.object({ accountCode: z.string().regex(/^\d{6}$/), propertyId: idSchema.nullish() });
export interface TransactionPosting {
  readonly assignmentId: string;
  readonly transactionId: string;
  readonly journalEntryId: string;
}

export interface UndoResult {
  readonly reversalEntryIds: readonly string[];
}

// --- Audit log ---

export interface AuditEntry {
  readonly id: string;
  readonly at: string;
  /** null = done by the system (the worker). */
  readonly userId: string | null;
  readonly tableName: string;
  readonly operation: "INSERT" | "UPDATE" | "DELETE";
  readonly rowId: string;
  readonly data: Readonly<Record<string, unknown>>;
}
