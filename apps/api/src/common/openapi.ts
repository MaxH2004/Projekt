import {
  applyCreditSchema,
  bankImportSchema,
  bankTransactionBookSchema,
  bankTransactionExpenseSchema,
  bankTransactionIgnoreSchema,
  bankTransactionLoanSchema,
  bankTransactionOtherSchema,
  bankTransactionRefundSchema,
  buildingInputSchema,
  chargeGenerateSchema,
  creditRefundSchema,
  depositInterestSchema,
  depreciationInputSchema,
  documentAttachSchema,
  emailChangeSchema,
  emailTokenSchema,
  ERROR_CODES,
  expenseInputSchema,
  expenseReverseSchema,
  graduatedStepsSchema,
  heatingPreviewSchema,
  indexAdjustmentSchema,
  indexBaseSchema,
  loanRepaymentInputSchema,
  localeChangeSchema,
  loginRequestSchema,
  meterInputSchema,
  meterReadingInputSchema,
  meterReplaceSchema,
  oauthCallbackRequestSchema,
  oauthStartRequestSchema,
  organizationDetailsSchema,
  organizationNameSchema,
  ownerInputSchema,
  passwordChangeSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  paymentInputSchema,
  paymentReminderInputSchema,
  paymentReverseSchema,
  personInputSchema,
  propertyInputSchema,
  prorationChangeSchema,
  registerRequestSchema,
  rentChangeSchema,
  secondFactorConfirmSchema,
  settlementConfigSchema,
  settlementFinalizeSchema,
  tenancyDepositSchema,
  tenancyEndSchema,
  tenancyInputSchema,
  tenancyOccupantsSchema,
  totpEnableRequestSchema,
  totpSetupRequestSchema,
  unitAreaInputSchema,
  unitInputSchema,
  unitPatchSchema,
} from "@hv/contracts";
import { z } from "zod";

export interface OpenApiDocument {
  readonly openapi: "3.1.0";
  readonly info: { readonly title: string; readonly version: string; readonly description: string };
  readonly components: {
    readonly securitySchemes: Record<string, unknown>;
    readonly schemas: Record<string, unknown>;
  };
  readonly paths: Record<string, Record<string, unknown>>;
}

type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

interface ParameterSpec {
  readonly name: string;
  readonly in: "path" | "query";
  readonly required?: boolean;
  readonly schema: Record<string, unknown>;
  readonly description?: string;
}

interface OperationSpec {
  readonly method: HttpMethod;
  readonly path: string;
  readonly tag: string;
  readonly summary: string;
  readonly public?: boolean;
  readonly params?: readonly ParameterSpec[];
  readonly bodySchema?: string;
  readonly bodyContentType?: string;
  readonly responseSchema?: string;
  readonly responses: Readonly<Record<string, string>>;
}

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

const SCHEMAS: Record<string, z.ZodType> = {
  RegisterRequest: registerRequestSchema,
  LoginRequest: loginRequestSchema,
  PasswordChangeRequest: passwordChangeSchema,
  EmailChangeRequest: emailChangeSchema,
  EmailTokenRequest: emailTokenSchema,
  PasswordResetRequest: passwordResetRequestSchema,
  PasswordResetConfirmRequest: passwordResetConfirmSchema,
  LocaleChangeRequest: localeChangeSchema,
  TotpSetupRequest: totpSetupRequestSchema,
  TotpEnableRequest: totpEnableRequestSchema,
  SecondFactorConfirmRequest: secondFactorConfirmSchema,
  OAuthStartRequest: oauthStartRequestSchema,
  OAuthCallbackRequest: oauthCallbackRequestSchema,
  OrganizationDetailsInput: organizationDetailsSchema,
  OrganizationNameInput: organizationNameSchema,
  OwnerInput: ownerInputSchema,
  PropertyInput: propertyInputSchema,
  BuildingInput: buildingInputSchema,
  UnitInput: unitInputSchema,
  UnitPatch: unitPatchSchema,
  UnitAreaInput: unitAreaInputSchema,
  PersonInput: personInputSchema,
  TenancyInput: tenancyInputSchema,
  TenancyEndInput: tenancyEndSchema,
  TenancyDepositInput: tenancyDepositSchema,
  TenancyOccupantsInput: tenancyOccupantsSchema,
  ProrationChangeInput: prorationChangeSchema,
  RentChangeInput: rentChangeSchema,
  GraduatedStepsInput: graduatedStepsSchema,
  IndexBaseInput: indexBaseSchema,
  IndexAdjustmentInput: indexAdjustmentSchema,
  DepositInterestInput: depositInterestSchema,
  MeterInput: meterInputSchema,
  MeterReadingInput: meterReadingInputSchema,
  MeterReplaceInput: meterReplaceSchema,
  ChargeGenerateInput: chargeGenerateSchema,
  PaymentInput: paymentInputSchema,
  PaymentReminderInput: paymentReminderInputSchema,
  PaymentReverseInput: paymentReverseSchema,
  ApplyCreditInput: applyCreditSchema,
  CreditRefundInput: creditRefundSchema,
  ExpenseInput: expenseInputSchema,
  ExpenseReverseInput: expenseReverseSchema,
  DepreciationInput: depreciationInputSchema,
  LoanRepaymentInput: loanRepaymentInputSchema,
  BankImportInput: bankImportSchema,
  BankTransactionBookInput: bankTransactionBookSchema,
  BankTransactionExpenseInput: bankTransactionExpenseSchema,
  BankTransactionLoanInput: bankTransactionLoanSchema,
  BankTransactionRefundInput: bankTransactionRefundSchema,
  BankTransactionOtherInput: bankTransactionOtherSchema,
  BankTransactionIgnoreInput: bankTransactionIgnoreSchema,
  DocumentAttachInput: documentAttachSchema,
  SettlementConfig: settlementConfigSchema,
  SettlementFinalize: settlementFinalizeSchema,
  HeatingPreviewInput: heatingPreviewSchema,
};

const uuidParam = (name = "id"): ParameterSpec => ({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } });
const queryStr = (name: string, required = false, description?: string): ParameterSpec => ({
  name,
  in: "query",
  required,
  schema: { type: "string" },
  ...(description ? { description } : {}),
});

const OPERATIONS: readonly OperationSpec[] = [
  // Health & OpenAPI
  { method: "get", path: "/health", tag: "health", summary: "Health and database readiness check", public: true, responses: { "200": "Service healthy", "503": "Database unreachable" } },
  { method: "get", path: "/openapi.json", tag: "health", summary: "OpenAPI 3.1 specification of the API", public: true, responses: { "200": "OpenAPI document" } },

  // Identity
  { method: "post", path: "/auth/register", tag: "identity", summary: "Register a user and organization", public: true, bodySchema: "RegisterRequest", responses: { "201": "Session cookie set (when email provider is inactive)", "202": "Verification email sent (when email provider is active)", "400": "Validation error", "409": "Email taken (when email provider is inactive)", "429": "Rate limited" } },
  { method: "post", path: "/auth/login", tag: "identity", summary: "Authenticate with password and optional second factor", public: true, bodySchema: "LoginRequest", responses: { "204": "Session cookie set", "400": "Validation error", "401": "Invalid credentials or TOTP required", "429": "Account locked or rate limited" } },
  { method: "post", path: "/auth/logout", tag: "identity", summary: "End the current session", responses: { "204": "Logged out", "401": "Unauthenticated" } },
  { method: "get", path: "/auth/me", tag: "identity", summary: "Current authenticated user and organization", responseSchema: "MeResponse", responses: { "200": "User details", "401": "Unauthenticated" } },
  { method: "post", path: "/auth/password", tag: "identity", summary: "Change password and end other sessions", bodySchema: "PasswordChangeRequest", responses: { "204": "Password updated", "401": "Invalid credentials", "429": "Account locked or rate limited" } },
  { method: "post", path: "/auth/email", tag: "identity", summary: "Change email address (sends confirmation mail when configured)", bodySchema: "EmailChangeRequest", responses: { "200": "Email updated or pending confirmation", "401": "Invalid credentials", "409": "Email taken", "429": "Account locked or rate limited" } },
  { method: "post", path: "/auth/email/verify", tag: "identity", summary: "Verify email address or confirm email change via one-time token", public: true, bodySchema: "EmailTokenRequest", responses: { "200": "Verification status", "400": "Invalid or expired token", "409": "Email taken", "429": "Rate limited" } },
  { method: "post", path: "/auth/email/resend-verification", tag: "identity", summary: "Re-send the email verification message", responses: { "204": "Sent if applicable", "429": "Rate limited" } },
  { method: "post", path: "/auth/password-reset/request", tag: "identity", summary: "Request a password reset email (always succeeds silently)", public: true, bodySchema: "PasswordResetRequest", responses: { "204": "Accepted", "429": "Rate limited" } },
  { method: "post", path: "/auth/password-reset/confirm", tag: "identity", summary: "Reset password using a one-time token and revoke all sessions", public: true, bodySchema: "PasswordResetConfirmRequest", responses: { "204": "Password reset", "400": "Invalid or expired token", "429": "Rate limited" } },
  { method: "post", path: "/auth/locale", tag: "identity", summary: "Persist interface language", bodySchema: "LocaleChangeRequest", responses: { "204": "Locale updated" } },
  { method: "post", path: "/auth/totp/setup", tag: "identity", summary: "Generate a TOTP secret and otpauth URI", bodySchema: "TotpSetupRequest", responses: { "200": "TOTP setup details", "401": "Invalid credentials", "409": "TOTP already enabled", "429": "Account locked or rate limited" } },
  { method: "post", path: "/auth/totp/enable", tag: "identity", summary: "Verify TOTP code and receive recovery codes", bodySchema: "TotpEnableRequest", responses: { "200": "Recovery codes", "401": "Invalid code", "409": "TOTP not set up or already enabled", "429": "Rate limited" } },
  { method: "post", path: "/auth/totp/disable", tag: "identity", summary: "Disable two-factor authentication", bodySchema: "SecondFactorConfirmRequest", responses: { "204": "TOTP disabled", "401": "Invalid credentials or code", "429": "Account locked or rate limited" } },
  { method: "post", path: "/auth/totp/recovery-codes", tag: "identity", summary: "Replace all recovery codes", bodySchema: "SecondFactorConfirmRequest", responses: { "200": "New recovery codes", "401": "Invalid credentials or code", "429": "Account locked or rate limited" } },
  { method: "get", path: "/auth/oauth/providers", tag: "identity", summary: "List configured OAuth quick-login providers", public: true, responses: { "200": "Configured providers" } },
  { method: "post", path: "/auth/oauth/{provider}/start", tag: "identity", summary: "Start an OAuth quick-login or account-linking flow", public: true, params: [{ name: "provider", in: "path", required: true, schema: { type: "string", enum: ["google", "apple", "microsoft"] } }], bodySchema: "OAuthStartRequest", responses: { "200": "Provider authorization URL", "400": "Validation error", "401": "Unauthenticated when linking", "503": "Provider not configured" } },
  { method: "post", path: "/auth/oauth/{provider}/callback", tag: "identity", summary: "Complete an OAuth quick-login or account-linking callback", public: true, params: [{ name: "provider", in: "path", required: true, schema: { type: "string", enum: ["google", "apple", "microsoft"] } }], bodySchema: "OAuthCallbackRequest", responses: { "200": "Authenticated or linked", "400": "Invalid state or unverified email", "409": "Account exists or already linked", "502": "Provider token exchange failed" } },
  { method: "delete", path: "/auth/oauth/{provider}", tag: "identity", summary: "Unlink an OAuth quick-login provider", params: [{ name: "provider", in: "path", required: true, schema: { type: "string", enum: ["google", "apple", "microsoft"] } }], responses: { "204": "Provider unlinked", "404": "Not linked", "409": "Cannot unlink last sign-in method" } },

  // Organization
  { method: "get", path: "/organization/details", tag: "organization", summary: "Sender address, bank details and settings", responseSchema: "OrganizationDetails", responses: { "200": "Organization details" } },
  { method: "put", path: "/organization/details", tag: "organization", summary: "Update sender address, bank details and settings", bodySchema: "OrganizationDetailsInput", responseSchema: "OrganizationDetails", responses: { "200": "Updated organization details" } },
  { method: "put", path: "/organization/name", tag: "organization", summary: "Rename the organization", bodySchema: "OrganizationNameInput", responses: { "200": "Updated organization details" } },
  { method: "get", path: "/organization/audit-log", tag: "organization", summary: "Append-only financial audit log", params: [queryStr("limit"), queryStr("before")], responses: { "200": "Audit log entries" } },
  { method: "get", path: "/organization/export", tag: "organization", summary: "Full JSON export of organization tables", responses: { "200": "Organization data export" } },

  // Owners, property, buildings, units
  { method: "get", path: "/owners", tag: "property", summary: "List owners", responses: { "200": "Owners" } },
  { method: "post", path: "/owners", tag: "property", summary: "Create an owner", bodySchema: "OwnerInput", responses: { "201": "Created owner" } },
  { method: "put", path: "/owners/{id}", tag: "property", summary: "Update an owner", params: [uuidParam()], bodySchema: "OwnerInput", responses: { "200": "Updated owner" } },
  { method: "delete", path: "/owners/{id}", tag: "property", summary: "Delete an unused owner", params: [uuidParam()], responses: { "204": "Deleted", "409": "Referenced by a property" } },
  { method: "get", path: "/properties", tag: "property", summary: "List properties", responses: { "200": "Properties" } },
  { method: "post", path: "/properties", tag: "property", summary: "Create a property", bodySchema: "PropertyInput", responses: { "201": "Created property" } },
  { method: "patch", path: "/properties/{id}", tag: "property", summary: "Rename a property", params: [uuidParam()], bodySchema: "PropertyInput", responses: { "200": "Updated property", "404": "Not found" } },
  { method: "delete", path: "/properties/{id}", tag: "property", summary: "Delete an unused property", params: [uuidParam()], responses: { "204": "Deleted", "404": "Not found", "409": "Referenced by other records" } },
  { method: "get", path: "/properties/{id}/buildings", tag: "property", summary: "List buildings of a property", params: [uuidParam()], responses: { "200": "Buildings" } },
  { method: "post", path: "/properties/{id}/buildings", tag: "property", summary: "Create a building", params: [uuidParam()], bodySchema: "BuildingInput", responses: { "201": "Created building" } },
  { method: "patch", path: "/buildings/{id}", tag: "property", summary: "Update a building address or federal state", params: [uuidParam()], bodySchema: "BuildingInput", responses: { "200": "Updated building" } },
  { method: "delete", path: "/buildings/{id}", tag: "property", summary: "Delete an unused building", params: [uuidParam()], responses: { "204": "Deleted", "409": "Referenced" } },
  { method: "get", path: "/buildings/{id}/units", tag: "property", summary: "List units of a building", params: [uuidParam()], responses: { "200": "Units" } },
  { method: "post", path: "/buildings/{id}/units", tag: "property", summary: "Create a unit", params: [uuidParam()], bodySchema: "UnitInput", responses: { "201": "Created unit" } },
  { method: "patch", path: "/units/{id}", tag: "property", summary: "Update a unit label or usage", params: [uuidParam()], bodySchema: "UnitPatch", responses: { "200": "Updated unit" } },
  { method: "delete", path: "/units/{id}", tag: "property", summary: "Delete an unused unit", params: [uuidParam()], responses: { "204": "Deleted", "409": "Referenced" } },
  { method: "get", path: "/units/{id}/areas", tag: "property", summary: "Floor area history of a unit", params: [uuidParam()], responses: { "200": "Area versions" } },
  { method: "put", path: "/units/{id}/area", tag: "property", summary: "Set floor area effective from a date", params: [uuidParam()], bodySchema: "UnitAreaInput", responses: { "200": "Updated area versions" } },

  // Persons & tenancies
  { method: "get", path: "/persons", tag: "tenancy", summary: "List persons", responses: { "200": "Persons" } },
  { method: "post", path: "/persons", tag: "tenancy", summary: "Create a person", bodySchema: "PersonInput", responses: { "201": "Created person" } },
  { method: "put", path: "/persons/{id}", tag: "tenancy", summary: "Update a person", params: [uuidParam()], bodySchema: "PersonInput", responses: { "200": "Updated person" } },
  { method: "delete", path: "/persons/{id}", tag: "tenancy", summary: "Delete an unused person", params: [uuidParam()], responses: { "204": "Deleted", "409": "Referenced" } },
  { method: "get", path: "/tenancies", tag: "tenancy", summary: "List tenancies with rent valid on a date", params: [queryStr("unitId"), queryStr("on")], responses: { "200": "Tenancies" } },
  { method: "post", path: "/tenancies", tag: "tenancy", summary: "Create a tenancy", bodySchema: "TenancyInput", responses: { "201": "Created tenancy", "409": "Overlapping tenancy" } },
  { method: "post", path: "/tenancies/{id}/end", tag: "tenancy", summary: "Set or update the end date of a tenancy", params: [uuidParam()], bodySchema: "TenancyEndInput", responses: { "200": "Updated tenancy" } },
  { method: "delete", path: "/tenancies/{id}", tag: "tenancy", summary: "Delete an unused tenancy", params: [uuidParam()], responses: { "204": "Deleted", "409": "Referenced" } },
  { method: "put", path: "/tenancies/{id}/deposit", tag: "tenancy", summary: "Record deposit amount and where held", params: [uuidParam()], bodySchema: "TenancyDepositInput", responses: { "200": "Updated tenancy" } },
  { method: "put", path: "/tenancies/{id}/occupants", tag: "tenancy", summary: "Record occupant count from a date", params: [uuidParam()], bodySchema: "TenancyOccupantsInput", responses: { "200": "Updated tenancy" } },
  { method: "put", path: "/tenancies/{id}/proration", tag: "tenancy", summary: "Change partial-month proration method", params: [uuidParam()], bodySchema: "ProrationChangeInput", responses: { "200": "Updated tenancy" } },
  { method: "put", path: "/tenancies/{id}/rent", tag: "tenancy", summary: "Change a rent component from a date (correction or increase)", params: [uuidParam()], bodySchema: "RentChangeInput", responses: { "200": "Updated tenancy" } },
  { method: "post", path: "/tenancies/{id}/graduated-steps", tag: "tenancy", summary: "Schedule graduated rent steps (§ 557a BGB)", params: [uuidParam()], bodySchema: "GraduatedStepsInput", responses: { "200": "Updated tenancy" } },
  { method: "put", path: "/tenancies/{id}/index-base", tag: "tenancy", summary: "Record consumer price index baseline (§ 557b BGB)", params: [uuidParam()], bodySchema: "IndexBaseInput", responses: { "200": "Updated tenancy" } },
  { method: "post", path: "/tenancies/{id}/index-adjustment", tag: "tenancy", summary: "Calculate or apply indexed rent adjustment (§ 557b BGB)", params: [uuidParam()], bodySchema: "IndexAdjustmentInput", responses: { "200": "Adjustment calculation result" } },
  { method: "get", path: "/tenancies/{id}/deposit-interest", tag: "tenancy", summary: "List deposit interest credits of a tenancy", params: [uuidParam()], responses: { "200": "Deposit interest entries" } },
  { method: "post", path: "/tenancies/{id}/deposit-interest", tag: "tenancy", summary: "Record deposit interest credit (books 180000 to 355000)", params: [uuidParam()], bodySchema: "DepositInterestInput", responses: { "201": "Recorded deposit interest" } },
  { method: "post", path: "/deposit-interest/{id}/reverse", tag: "tenancy", summary: "Reverse a deposit interest credit", params: [uuidParam()], bodySchema: "PaymentReverseInput", responses: { "204": "Reversed" } },

  // Metering
  { method: "get", path: "/meters", tag: "metering", summary: "List meters by unit or building", params: [queryStr("unitId"), queryStr("buildingId")], responses: { "200": "Meters" } },
  { method: "post", path: "/meters", tag: "metering", summary: "Create a meter", bodySchema: "MeterInput", responses: { "201": "Created meter" } },
  { method: "post", path: "/meters/{id}/replace", tag: "metering", summary: "Replace a meter keeping continuous reading history", params: [uuidParam()], bodySchema: "MeterReplaceInput", responses: { "201": "Replacement meter", "409": "Already replaced", "422": "Final reading not plausible" } },
  { method: "delete", path: "/meters/{id}", tag: "metering", summary: "Delete a meter", params: [uuidParam()], responses: { "204": "Deleted" } },
  { method: "get", path: "/meters/{id}/readings", tag: "metering", summary: "List meter readings", params: [uuidParam()], responses: { "200": "Meter readings" } },
  { method: "post", path: "/meters/{id}/readings", tag: "metering", summary: "Record a plausible meter reading", params: [uuidParam()], bodySchema: "MeterReadingInput", responses: { "201": "Created reading", "422": "Reading not plausible" } },
  { method: "delete", path: "/meter-readings/{id}", tag: "metering", summary: "Delete a meter reading", params: [uuidParam()], responses: { "204": "Deleted" } },

  // Finance (charges, payments, credit, accounts, expenses, income statement)
  { method: "post", path: "/charges/generate", tag: "finance", summary: "Generate missing monthly rent charges", bodySchema: "ChargeGenerateInput", responses: { "200": "Generated charges" } },
  { method: "get", path: "/charges", tag: "finance", summary: "List rent charges", params: [queryStr("tenancyId"), queryStr("month"), queryStr("status")], responses: { "200": "Charges" } },
  { method: "post", path: "/charges/{id}/cancel", tag: "finance", summary: "Cancel an unpaid charge", params: [uuidParam()], responses: { "200": "Cancelled charge", "409": "Charge already paid" } },
  { method: "get", path: "/payments", tag: "finance", summary: "List tenant payments", params: [queryStr("tenancyId")], responses: { "200": "Payments" } },
  { method: "post", path: "/payments", tag: "finance", summary: "Record a tenant payment", bodySchema: "PaymentInput", responses: { "201": "Recorded payment", "409": "Allocation exceeds open amount" } },
  { method: "post", path: "/payments/{id}/reverse", tag: "finance", summary: "Reverse a tenant payment", params: [uuidParam()], bodySchema: "PaymentReverseInput", responses: { "200": "Reversed payment", "409": "Already reversed or credit refunded" } },
  { method: "get", path: "/tenancies/{id}/balance", tag: "finance", summary: "Charged, paid, open and credit balance of a tenancy", params: [uuidParam()], responses: { "200": "Tenancy balance" } },
  { method: "get", path: "/tenancies/{id}/reminders", tag: "finance", summary: "List recorded payment reminders for a tenancy", params: [uuidParam()], responses: { "200": "Payment reminders" } },
  { method: "post", path: "/tenancies/{id}/reminders", tag: "finance", summary: "Record a payment reminder snapshot (dunning level 1..3 and optional fee)", params: [uuidParam()], bodySchema: "PaymentReminderInput", responses: { "201": "Recorded payment reminder", "409": "No overdue items" } },
  { method: "get", path: "/reminders/{id}", tag: "finance", summary: "Get a recorded payment reminder snapshot", params: [uuidParam()], responses: { "200": "Payment reminder", "404": "Not found" } },
  { method: "delete", path: "/reminders/{id}", tag: "finance", summary: "Delete a recorded payment reminder", params: [uuidParam()], responses: { "204": "Deleted", "404": "Not found" } },
  { method: "post", path: "/tenancies/{id}/apply-credit", tag: "finance", summary: "Apply tenant credit to open charges", params: [uuidParam()], bodySchema: "ApplyCreditInput", responses: { "200": "Amount applied" } },
  { method: "get", path: "/tenancies/{id}/refunds", tag: "finance", summary: "List refunds for a tenancy", params: [uuidParam()], responses: { "200": "Refunds" } },
  { method: "post", path: "/tenancies/{id}/refunds", tag: "finance", summary: "Record a credit or settlement refund", params: [uuidParam()], bodySchema: "CreditRefundInput", responses: { "201": "Recorded refund", "409": "Insufficient credit" } },
  { method: "post", path: "/refunds/{id}/reverse", tag: "finance", summary: "Reverse a refund", params: [uuidParam()], bodySchema: "PaymentReverseInput", responses: { "200": "Reversed refund" } },
  { method: "get", path: "/accounts", tag: "finance", summary: "Chart of accounts", responses: { "200": "Accounts" } },
  { method: "get", path: "/expenses", tag: "finance", summary: "List expenses", params: [queryStr("propertyId"), queryStr("from"), queryStr("to")], responses: { "200": "Expenses" } },
  { method: "post", path: "/expenses", tag: "finance", summary: "Record an expense split over lines", bodySchema: "ExpenseInput", responses: { "201": "Recorded expense" } },
  { method: "post", path: "/expenses/{id}/reverse", tag: "finance", summary: "Reverse an expense", params: [uuidParam()], bodySchema: "ExpenseReverseInput", responses: { "200": "Reversed expense" } },
  { method: "get", path: "/depreciation", tag: "finance", summary: "List building depreciation (AfA, 622100) entries", params: [queryStr("from"), queryStr("to")], responses: { "200": "Depreciation entries" } },
  { method: "post", path: "/depreciation", tag: "finance", summary: "Record non-cash building depreciation (AfA, 622100)", bodySchema: "DepreciationInput", responses: { "201": "Recorded depreciation entry" } },
  { method: "post", path: "/depreciation/{id}/reverse", tag: "finance", summary: "Reverse a depreciation entry", params: [uuidParam()], bodySchema: "ExpenseReverseInput", responses: { "204": "Reversed" } },
  { method: "get", path: "/loan-repayments", tag: "finance", summary: "List loan repayment entries split into interest and principal", params: [queryStr("from"), queryStr("to")], responses: { "200": "Loan repayment entries" } },
  { method: "post", path: "/loan-repayments", tag: "finance", summary: "Record a loan repayment split into deductible interest (730000) and principal (350000)", bodySchema: "LoanRepaymentInput", responses: { "201": "Recorded loan repayment" } },
  { method: "post", path: "/loan-repayments/{id}/reverse", tag: "finance", summary: "Reverse a loan repayment entry", params: [uuidParam()], bodySchema: "ExpenseReverseInput", responses: { "204": "Reversed" } },
  { method: "get", path: "/reports/income-statement", tag: "finance", summary: "Cash-basis income and expenses per property", params: [queryStr("from", true), queryStr("to", true)], responses: { "200": "Income statement" } },

  // Banking
  { method: "post", path: "/bank-imports", tag: "banking", summary: "Import a bank statement (CAMT.053 or CSV)", bodySchema: "BankImportInput", responses: { "200": "Import counts per account", "400": "Unreadable statement" } },
  { method: "get", path: "/bank-reconciliation", tag: "banking", summary: "Compare ledger bank balance against imported statements", responses: { "200": "Bank reconciliation summary" } },
  { method: "get", path: "/bank-transactions", tag: "banking", summary: "List imported bank transactions with tenancy suggestions", params: [queryStr("status")], responses: { "200": "Bank transactions" } },
  { method: "post", path: "/bank-transactions/{id}/book", tag: "banking", summary: "Book an incoming transaction as rent payment", params: [uuidParam()], bodySchema: "BankTransactionBookInput", responses: { "201": "Recorded payment" } },
  { method: "post", path: "/bank-transactions/{id}/book-expense", tag: "banking", summary: "Book an outgoing transaction as expense", params: [uuidParam()], bodySchema: "BankTransactionExpenseInput", responses: { "201": "Recorded expense" } },
  { method: "post", path: "/bank-transactions/{id}/book-refund", tag: "banking", summary: "Book an outgoing transaction as tenant refund", params: [uuidParam()], bodySchema: "BankTransactionRefundInput", responses: { "201": "Recorded refund" } },
  { method: "post", path: "/bank-transactions/{id}/book-other", tag: "banking", summary: "Book a transaction directly to a ledger account", params: [uuidParam()], bodySchema: "BankTransactionOtherInput", responses: { "201": "Updated bank transaction" } },
  { method: "post", path: "/bank-transactions/{id}/book-loan", tag: "banking", summary: "Book an outgoing bank transaction as a split loan repayment (interest + principal)", params: [uuidParam()], bodySchema: "BankTransactionLoanInput", responses: { "201": "Updated bank transaction" } },
  { method: "post", path: "/bank-bookings/{id}/reverse", tag: "banking", summary: "Reverse a direct bank booking", params: [uuidParam()], bodySchema: "PaymentReverseInput", responses: { "204": "Reversed" } },
  { method: "put", path: "/bank-transactions/{id}/ignored", tag: "banking", summary: "Mark or unmark a transaction as ignored", params: [uuidParam()], bodySchema: "BankTransactionIgnoreInput", responses: { "200": "Updated bank transaction" } },

  // Documents
  { method: "post", path: "/documents/upload", tag: "documents", summary: "Upload a document or receipt (including unassigned inbox receipts) as raw bytes", params: [queryStr("kind", true), queryStr("fileName", true), queryStr("propertyId"), queryStr("tenancyId"), queryStr("expenseId")], bodyContentType: "application/octet-stream", responses: { "201": "Uploaded document info", "413": "File too large", "415": "File type not accepted", "503": "Storage unavailable" } },
  { method: "get", path: "/documents", tag: "documents", summary: "List documents by property, tenancy, expense, receipts or inbox", params: [queryStr("propertyId"), queryStr("tenancyId"), queryStr("expenseId"), queryStr("receipts"), queryStr("inbox")], responses: { "200": "Document list" } },
  { method: "get", path: "/documents/{id}/content", tag: "documents", summary: "Download document bytes", params: [uuidParam()], responses: { "200": "Raw file download", "404": "Not found" } },
  { method: "post", path: "/documents/{id}/attach", tag: "documents", summary: "Attach an unassigned inbox receipt to an expense", params: [uuidParam()], bodySchema: "DocumentAttachInput", responseSchema: "DocumentInfo", responses: { "200": "Attached document info", "404": "Document or expense not found", "409": "Document already attached or not a receipt" } },
  { method: "post", path: "/documents/{id}/extract", tag: "documents", summary: "Extract invoice/receipt fields for user confirmation", params: [uuidParam()], responseSchema: "DocumentExtractionResult", responses: { "200": "Extracted invoice suggestion fields", "404": "Document not found", "503": "Extraction provider unavailable" } },
  { method: "delete", path: "/documents/{id}", tag: "documents", summary: "Delete a non-receipt document or unassigned inbox receipt", params: [uuidParam()], responses: { "204": "Deleted", "404": "Not found", "409": "Attached receipts cannot be deleted" } },

  // Settlements
  { method: "get", path: "/settlements", tag: "settlement", summary: "List operating cost settlements", params: [queryStr("propertyId")], responses: { "200": "Settlement summaries" } },
  { method: "get", path: "/settlements/draft", tag: "settlement", summary: "Load settlement inputs for a property and period", params: [queryStr("propertyId", true), queryStr("from", true), queryStr("to", true), queryStr("costBasis")], responses: { "200": "Settlement draft" } },
  { method: "post", path: "/settlements/preview", tag: "settlement", summary: "Preview settlement calculation without storing", bodySchema: "SettlementConfig", responses: { "200": "Settlement result", "422": "Missing area, keys or persons" } },
  { method: "post", path: "/settlements/heating-preview", tag: "settlement", summary: "Preview heating and hot water settlement under HeizkostenV and CO2KostAufG", bodySchema: "HeatingPreviewInput", responses: { "200": "Heating settlement preview", "400": "Invalid heating configuration", "422": "Missing area or heating costs" } },
  { method: "post", path: "/settlements", tag: "settlement", summary: "Finalize and persist an operating cost settlement", bodySchema: "SettlementFinalize", responses: { "201": "Stored settlement", "409": "Overlapping settlement", "422": "Invalid settlement input" } },
  { method: "post", path: "/settlements/{id}/correct", tag: "settlement", summary: "Create a correction settlement superseding an earlier finalized settlement", params: [uuidParam()], bodySchema: "SettlementFinalize", responses: { "201": "Correction settlement with balance deltas", "409": "Settlement already superseded or cancelled" } },
  { method: "post", path: "/settlements/{id}/cancel", tag: "settlement", summary: "Cancel an unpaid settlement", params: [uuidParam()], responses: { "200": "Cancelled settlement", "409": "Payments or refunds already exist" } },
  { method: "get", path: "/settlements/{id}", tag: "settlement", summary: "Get a stored settlement", params: [uuidParam()], responses: { "200": "Settlement", "404": "Not found" } },

  // Deadlines
  { method: "get", path: "/deadlines", tag: "deadlines", summary: "Upcoming and overdue statutory/contract deadlines", params: [queryStr("today")], responses: { "200": "Deadlines" } },

  // Tax (§ 21 EStG / Anlage V and § 35a EStG)
  { method: "get", path: "/tax/anlage-v", tag: "tax", summary: "Anlage V (§ 21 EStG) summary and itemized entries per property", params: [queryStr("year", true), queryStr("propertyId")], responses: { "200": "Anlage V report" } },
  { method: "get", path: "/tax/anlage-v/csv", tag: "tax", summary: "Anlage V export as UTF-8 semicolon CSV", params: [queryStr("year", true), queryStr("propertyId")], responses: { "200": "CSV download" } },
  { method: "get", path: "/tax/section-35a", tag: "tax", summary: "Separate reporting of § 35a EStG labour costs and tenant shares", params: [queryStr("year", true), queryStr("propertyId")], responses: { "200": "Section 35a report" } },
];

/** Builds the OpenAPI 3.1.0 description of the API from the shared contracts. */
export function buildOpenApiDocument(): OpenApiDocument {
  const schemas: Record<string, unknown> = {
    ErrorResponse: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", enum: [...ERROR_CODES] },
        fields: { type: "array", items: { type: "string" } },
      },
    },
    MeResponse: {
      type: "object",
      required: ["userId", "email", "emailVerified", "locale", "organizationId", "organizationName", "totpEnabled", "hasPassword", "oauthProviders"],
      properties: {
        userId: { type: "string", format: "uuid" },
        email: { type: "string", format: "email" },
        emailVerified: { type: "boolean" },
        locale: { type: "string" },
        organizationId: { type: "string", format: "uuid" },
        organizationName: { type: "string" },
        totpEnabled: { type: "boolean" },
        hasPassword: { type: "boolean" },
        oauthProviders: { type: "array", items: { type: "object" } },
      },
    },
    OrganizationDetails: {
      type: "object",
      required: ["name", "street", "postalCode", "city", "accountHolder", "iban", "autoGenerateCharges"],
      properties: {
        name: { type: "string" },
        street: { type: ["string", "null"] },
        postalCode: { type: ["string", "null"] },
        city: { type: ["string", "null"] },
        accountHolder: { type: ["string", "null"] },
        iban: { type: ["string", "null"] },
        autoGenerateCharges: { type: "boolean" },
      },
    },
    DocumentInfo: {
      type: "object",
      required: ["id", "kind", "fileName", "contentType", "sizeBytes", "uploadedAt", "deletable"],
      properties: {
        id: { type: "string", format: "uuid" },
        kind: { type: "string" },
        fileName: { type: "string" },
        contentType: { type: "string" },
        sizeBytes: { type: "integer" },
        uploadedAt: { type: "string" },
        propertyId: { type: ["string", "null"] },
        tenancyId: { type: ["string", "null"] },
        expenseId: { type: ["string", "null"] },
        deletable: { type: "boolean" },
      },
    },
    DocumentExtractionResult: {
      type: "object",
      required: ["documentId", "provider", "invoiceDate", "invoiceNumber", "supplierName", "totalCents", "servicePeriodFrom", "servicePeriodTo", "costTypeHint"],
      properties: {
        documentId: { type: "string", format: "uuid" },
        provider: { type: "string" },
        invoiceDate: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
        invoiceNumber: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
        supplierName: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
        totalCents: { type: "object", properties: { value: { type: ["integer", "null"] }, confidence: { type: "number" } } },
        servicePeriodFrom: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
        servicePeriodTo: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
        costTypeHint: { type: "object", properties: { value: { type: ["string", "null"] }, confidence: { type: "number" } } },
      },
    },
  };
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    schemas[name] = toJsonSchema(schema);
  }

  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPERATIONS) {
    const entry = (paths[op.path] ??= {});
    const operation: Record<string, unknown> = {
      tags: [op.tag],
      summary: op.summary,
      ...(op.public ? {} : { security: [{ sessionCookie: [] }] }),
      ...(op.params?.length ? { parameters: op.params } : {}),
      ...(op.bodySchema
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: { $ref: `#/components/schemas/${op.bodySchema}` } } },
            },
          }
        : op.bodyContentType
          ? {
              requestBody: {
                required: true,
                content: { [op.bodyContentType]: { schema: { type: "string", format: "binary" } } },
              },
            }
          : {}),
      responses: Object.fromEntries(
        Object.entries(op.responses).map(([status, description]) => [
          status,
          Number(status) >= 400
            ? { description, content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } } }
            : op.responseSchema && (status === "200" || status === "201")
              ? { description, content: { "application/json": { schema: { $ref: `#/components/schemas/${op.responseSchema}` } } } }
              : { description },
        ]),
      ),
    };
    entry[op.method] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "UnitWerk API",
      version: "1.0.0",
      description: "Internal REST API for UnitWerk rental property management. Errors are returned as machine-readable codes from @hv/contracts.",
    },
    components: {
      securitySchemes: {
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "session",
        },
      },
      schemas,
    },
    paths,
  };
}
