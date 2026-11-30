/**
 * Error codes the API returns as `{ "code": "..." }`. The interface maps them
 * to translated messages; the API never sends sentences.
 */
export const ERROR_CODES = [
  "validation_failed",
  "unauthenticated",
  "invalid_credentials",
  "account_locked",
  "totp_required",
  "invalid_totp",
  "totp_not_set_up",
  "totp_already_enabled",
  "email_taken",
  "rate_limited",
  "not_found",
  "conflict",
  "invalid_bank_file",
  "bank_account_mismatch",
  "transaction_not_assignable",
  "designation_exceeds_open_item",
  "designation_exceeds_payment",
  "account_not_postable",
  "assignment_already_undone",
  "refund_exceeds_credit",
  "assignment_has_refunds",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorResponse {
  readonly code: ErrorCode;
  /** For validation_failed: the paths of the offending fields. */
  readonly fields?: readonly string[];
}
