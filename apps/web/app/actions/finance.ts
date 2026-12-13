"use server";

import type { Expense, RentCharge } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { api, ApiFailure } from "../../lib/api";
import { assertId, fields, formAction, InvalidInput, type FormState } from "../../lib/form";
import { today } from "../../lib/money";
import { sendDocument } from "./documents";

/** Decodes uploaded bank CSV text as UTF-8, falling back to Windows-1252 (common in German bank exports). */
async function decodeCsvFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

export async function generateCharges(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api<RentCharge[]>("POST", "/charges/generate", { month: fields(data).text("month") });
    revalidatePath("/rent");
  });
}

export async function cancelCharge(id: string, tenancyId: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    await api("POST", `/charges/${safeId}/cancel`);
    revalidatePath(`/tenancies/${safeTenancyId}`);
  });
}

export async function recordPayment(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    const f = fields(data);
    const amountCents = f.money("amountCents");
    if (amountCents <= 0) throw new InvalidInput(["amountCents"]);
    // Charges ticked by the user are covered in the order shown, up to the amount;
    // without a tick the API covers the oldest charges first.
    const chosen = f.all("chargeIds");
    let allocations: { chargeId: string; amountCents: number }[] | undefined;
    if (chosen.length > 0) {
      const q = new URLSearchParams({ tenancyId: safeTenancyId, status: "open" });
      const open = await api<RentCharge[]>("GET", `/charges?${q}`);
      let left = amountCents;
      allocations = [];
      for (const charge of open.filter((c) => chosen.includes(c.id))) {
        if (left === 0) break;
        const take = Math.min(charge.openCents, left);
        allocations.push({ chargeId: charge.id, amountCents: take });
        left -= take;
      }
      if (allocations.length === 0) throw new ApiFailure(409, "conflict", ["allocations"]);
    }
    await api("POST", "/payments", { tenancyId: safeTenancyId, receivedOn: f.text("receivedOn"), amountCents, reference: f.optionalText("reference"), allocations });
    revalidatePath(`/tenancies/${safeTenancyId}`);
    revalidatePath("/rent");
    revalidatePath("/");
  });
}

export async function applyCredit(tenancyId: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    await api("POST", `/tenancies/${safeTenancyId}/apply-credit`, { bookingDate: today() });
    revalidatePath(`/tenancies/${safeTenancyId}`);
    revalidatePath("/rent");
    revalidatePath("/");
  });
}

/** An overpayment paid back, or a settlement credit when `settlementId` is given. */
export async function refundCredit(tenancyId: string, settlementId: string | null, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    const safeSettlementId = settlementId ? assertId(settlementId, "settlementId") : null;
    const f = fields(data);
    await api("POST", `/tenancies/${safeTenancyId}/refunds`, safeSettlementId
      ? { reason: "settlement", settlementId: safeSettlementId, paidOn: f.text("paidOn") }
      : { reason: "overpayment", amountCents: f.money("amountCents"), paidOn: f.text("paidOn") });
    revalidatePath(`/tenancies/${safeTenancyId}`);
    if (safeSettlementId) revalidatePath(`/settlements/${safeSettlementId}`);
  });
}

export async function reverseRefund(id: string, tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    await api("POST", `/refunds/${safeId}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath(`/tenancies/${safeTenancyId}`);
    revalidatePath("/bank");
    revalidatePath("/reports");
    revalidatePath("/");
  });
}

export async function cancelSettlement(id: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    await api("POST", `/settlements/${safeId}/cancel`);
    revalidatePath(`/settlements/${safeId}`);
    revalidatePath("/settlements");
  });
}

export async function bookTransactionAsRefund(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    // One select carries both kinds: "overpayment:<tenancy>" or "settlement:<settlement>:<tenancy>".
    const [reason, first, second] = fields(data).text("refund").split(":");
    const body = reason === "settlement" ? { reason, settlementId: first, tenancyId: second } : { reason: "overpayment", tenancyId: first };
    await api("POST", `/bank-transactions/${safeId}/book-refund`, body);
    revalidatePath("/bank");
  });
}

export async function bookTransactionOther(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const f = fields(data);
    await api("POST", `/bank-transactions/${safeId}/book-other`, {
      accountCode: f.text("accountCode"),
      propertyId: f.optionalText("propertyId"),
      description: f.optionalText("description"),
    });
    revalidatePath("/bank");
  });
}

export async function reversePayment(id: string, tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safeTenancyId = assertId(tenancyId, "tenancyId");
    await api("POST", `/payments/${safeId}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath(`/tenancies/${safeTenancyId}`);
    revalidatePath("/bank");
    revalidatePath("/rent");
    revalidatePath("/reports");
    revalidatePath("/");
  });
}

export async function importStatement(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const file = fields(data).file("file");
    if (file.size > 1_500_000) throw new ApiFailure(413, "file_too_large", ["file"]);
    await api("POST", "/bank-imports", { format: "camt053", content: await file.text() });
    revalidatePath("/bank");
    revalidatePath("/");
  });
}

function parseColRef(raw: string | null): string | number | undefined {
  if (!raw) return undefined;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

export async function importCsvStatement(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const file = f.file("file");
    if (file.size > 1_500_000) throw new ApiFailure(413, "file_too_large", ["file"]);
    const iban = f.text("iban");
    const delimiter = f.rawText("delimiter");
    const decimalSeparator = f.text("decimalSeparator");
    const dateFormat = f.text("dateFormat");
    const skipRowsRaw = f.optionalText("skipRows");
    const skipRows = skipRowsRaw ? Number(skipRowsRaw) : 0;
    if (!Number.isInteger(skipRows) || skipRows < 0 || skipRows > 50) throw new InvalidInput(["skipRows"]);
    const hasHeader = data.get("hasHeader") === "true";

    const bookingDate = parseColRef(f.text("bookingDateCol"));
    const amount = parseColRef(f.text("amountCol"));
    if (bookingDate === undefined) throw new InvalidInput(["bookingDateCol"]);
    if (amount === undefined) throw new InvalidInput(["amountCol"]);

    const remittanceRaw = f.optionalText("remittanceCol");
    const remittanceParts = remittanceRaw
      ? remittanceRaw
          .split(",")
          .map((s) => parseColRef(s.trim()))
          .filter((v): v is string | number => v !== undefined)
      : [];

    await api("POST", "/bank-imports", {
      format: "csv",
      iban,
      content: await decodeCsvFile(file),
      mapping: {
        delimiter,
        decimalSeparator,
        dateFormat,
        hasHeader,
        skipRows,
        columns: {
          bookingDate,
          amount,
          valueDate: parseColRef(f.optionalText("valueDateCol")),
          creditDebit: parseColRef(f.optionalText("creditDebitCol")),
          counterpartyName: parseColRef(f.optionalText("counterpartyNameCol")),
          counterpartyIban: parseColRef(f.optionalText("counterpartyIbanCol")),
          remittanceInfo: remittanceParts.length > 1 ? remittanceParts : remittanceParts[0],
          currency: parseColRef(f.optionalText("currencyCol")),
          status: parseColRef(f.optionalText("statusCol")),
        },
      },
    });
    revalidatePath("/bank");
    revalidatePath("/");
  });
}

export async function bookTransaction(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("POST", `/bank-transactions/${assertId(id)}/book`, { tenancyId: fields(data).text("tenancyId") });
    revalidatePath("/bank");
  });
}

export async function bookTransactionAsExpense(id: string, amountCents: number, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    await api("POST", `/bank-transactions/${assertId(id)}/book-expense`, {
      description: f.optionalText("description"),
      lines: [{ accountCode: f.text("accountCode"), propertyId: f.text("propertyId"), amountCents, operatingCostCategory: f.optionalText("operatingCostCategory") }],
    });
    revalidatePath("/bank");
  });
}

export async function setTransactionIgnored(id: string, ignored: boolean, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    await api("PUT", `/bank-transactions/${assertId(id)}/ignored`, { ignored });
    revalidatePath("/bank");
  });
}

export async function recordExpense(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const receipt = data.get("receipt");
    const file = receipt instanceof File && receipt.size > 0 ? receipt : null;
    if (file && file.size > 10 * 1024 * 1024) throw new ApiFailure(413, "file_too_large", ["receipt"]);
    // Lines are numbered from 0 without gaps (components/expense-lines.tsx).
    const lines = [];
    for (let i = 0; data.has(`accountCode_${i}`); i++) {
      lines.push({
        accountCode: f.text(`accountCode_${i}`),
        propertyId: f.text(`propertyId_${i}`),
        amountCents: f.money(`amount_${i}`),
        operatingCostCategory: f.optionalText(`category_${i}`),
        section35aHouseholdCents: f.optionalMoney(`section35aHousehold_${i}`),
        section35aCraftsmanCents: f.optionalMoney(`section35aCraftsman_${i}`),
        servicePeriodFrom: f.optionalText(`servicePeriodFrom_${i}`),
        servicePeriodTo: f.optionalText(`servicePeriodTo_${i}`),
      });
    }
    const expense = await api<Expense>("POST", "/expenses", {
      paidOn: f.text("paidOn"),
      paidFrom: f.text("paidFrom"),
      vendor: f.optionalText("vendor"),
      description: f.optionalText("description"),
      lines,
    });
    const inboxDocumentId = f.optionalText("inboxDocumentId");
    const safeInboxId = inboxDocumentId ? assertId(inboxDocumentId, "inboxDocumentId") : null;
    // Always revalidate even if receipt upload/attach fails, so the booked expense is immediately visible and not duplicated.
    try {
      if (file) await sendDocument(file, "receipt", { expenseId: expense.id });
      if (safeInboxId) await api("POST", `/documents/${safeInboxId}/attach`, { expenseId: expense.id });
    } finally {
      revalidatePath("/expenses");
      revalidatePath("/reports");
    }
  });
}

export async function reverseExpense(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("POST", `/expenses/${assertId(id)}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath("/expenses");
    revalidatePath("/bank");
    revalidatePath("/reports");
    revalidatePath("/");
  });
}

export async function recordDepreciation(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    await api("POST", "/depreciation", {
      propertyId: assertId(f.text("propertyId"), "propertyId"),
      bookingDate: f.text("bookingDate"),
      amountCents: f.money("amount"),
    });
    revalidatePath("/expenses");
    revalidatePath("/reports");
    revalidatePath("/reports/anlage-v");
  });
}

export async function reverseDepreciation(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("POST", `/depreciation/${assertId(id)}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath("/expenses");
    revalidatePath("/reports");
    revalidatePath("/reports/anlage-v");
  });
}

export async function recordLoanRepayment(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    await api("POST", "/loan-repayments", {
      propertyId: assertId(f.text("propertyId"), "propertyId"),
      paidOn: f.text("paidOn"),
      paidFrom: f.text("paidFrom"),
      interestCents: f.optionalMoney("interest"),
      principalCents: f.optionalMoney("principal"),
    });
    revalidatePath("/expenses");
    revalidatePath("/bank");
    revalidatePath("/reports");
    revalidatePath("/reports/anlage-v");
  });
}

export async function reverseLoanRepayment(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("POST", `/loan-repayments/${assertId(id)}/reverse`, { bookingDate: fields(data).text("bookingDate") });
    revalidatePath("/expenses");
    revalidatePath("/bank");
    revalidatePath("/reports");
    revalidatePath("/reports/anlage-v");
  });
}

export async function bookTransactionAsLoan(id: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    await api("POST", `/bank-transactions/${assertId(id)}/book-loan`, {
      propertyId: assertId(f.text("propertyId"), "propertyId"),
      interestCents: f.optionalMoney("interest"),
      principalCents: f.optionalMoney("principal"),
      description: f.optionalText("description"),
    });
    revalidatePath("/bank");
    revalidatePath("/expenses");
    revalidatePath("/reports");
    revalidatePath("/reports/anlage-v");
  });
}

export async function recordPaymentReminder(tenancyId: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const level = Number(f.text("level"));
    if (level !== 1 && level !== 2 && level !== 3) throw new InvalidInput(["level"]);
    await api("POST", `/tenancies/${assertId(tenancyId)}/reminders`, {
      level,
      issuedOn: f.text("issuedOn"),
      payUntil: f.text("payUntil"),
      feeCents: f.optionalMoney("fee"),
      note: f.optionalText("note"),
    });
    revalidatePath(`/tenancies/${tenancyId}`);
  });
}

export async function deletePaymentReminder(id: string, tenancyId: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    await api("DELETE", `/reminders/${assertId(id)}`);
    revalidatePath(`/tenancies/${tenancyId}`);
  });
}
