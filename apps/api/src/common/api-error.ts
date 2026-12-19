import { HttpException } from "@nestjs/common";
import type { ErrorCode, ErrorResponse } from "@hv/contracts";
import type { z } from "zod";

const STATUS: Record<ErrorCode, number> = {
  validation_failed: 400,
  unauthenticated: 401,
  invalid_credentials: 401,
  account_locked: 429,
  totp_required: 401,
  invalid_totp: 401,
  totp_not_set_up: 409,
  totp_already_enabled: 409,
  email_taken: 409,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  file_type_not_accepted: 415,
  credit_insufficient: 409,
  reading_not_plausible: 422,
  file_too_large: 413,
  file_storage_unavailable: 503,
  document_extraction_unavailable: 503,
  allocation_exceeds_open_amount: 409,
  bank_statement_unreadable: 400,
  bank_transaction_not_bookable: 409,
  settlement_unit_area: 422,
  settlement_key_missing: 422,
  settlement_persons_missing: 422,
  settlement_nothing_to_settle: 422,
  oauth_provider_not_configured: 503,
  oauth_state_invalid: 400,
  oauth_exchange_failed: 502,
  oauth_email_unverified: 400,
  oauth_account_exists: 409,
  oauth_already_linked: 409,
  oauth_cannot_unlink_last: 409,
  email_token_invalid: 400,
  email_unverified: 403,
};

/** An error the client can act on. The body is `{ code, fields? }`, never a sentence. */
export class ApiError extends HttpException {
  constructor(code: ErrorCode, fields?: readonly string[]) {
    const body: ErrorResponse = fields ? { code, fields } : { code };
    super(body, STATUS[code]);
  }
}

/** Validates a request body against a shared schema. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
  throw new ApiError("validation_failed", fields);
}
