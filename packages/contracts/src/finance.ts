import { z } from "zod";
import { idSchema, isoDateSchema, type RentComponentKind } from "./master-data.js";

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

// --- Rent charges ---

export const chargeGenerationSchema = z.object({ month: monthSchema });
export interface ChargeGenerationResult {
  /** Number of charges created; existing ones are left as they are. */
  readonly created: number;
}

export interface RentCharge {
  readonly id: string;
  readonly tenancyId: string;
  /** YYYY-MM */
  readonly month: string;
  readonly kind: RentComponentKind;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly openCents: number;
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
  /** Set once the transaction is assigned and posted. */
  readonly tenancyId: string | null;
  readonly journalEntryId: string | null;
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

export const assignTransactionSchema = z.object({ tenancyId: idSchema });
export interface PaymentAssignment {
  readonly transactionId: string;
  readonly tenancyId: string;
  readonly journalEntryId: string;
  readonly allocations: readonly { readonly chargeId: string; readonly amountCents: number }[];
}
