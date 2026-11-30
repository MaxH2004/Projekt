"use server";

import { api } from "../../lib/api";
import { field, invalid, submit } from "../../lib/forms";
import { parseEuroToCents } from "../../lib/money";

export async function generateCharges(form: FormData): Promise<void> {
  await submit("/open-items", async () => {
    const result = await api<{ created: number }>("POST", "/rent-charges/generate", { month: field(form, "month") });
    return `/open-items?created=${result.created}`;
  });
}

export async function createBankAccount(form: FormData): Promise<void> {
  await submit("/bank", async () => {
    await api("POST", "/bank-accounts", { name: field(form, "name"), iban: field(form, "iban") });
  });
}

export async function importStatement(form: FormData): Promise<void> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) invalid("/bank", ["content"]);
  const content = await file.text();
  await submit("/bank", async () => {
    const result = await api<{ imported: number; skipped: number }>("POST", `/bank-accounts/${field(form, "bankAccountId")}/imports`, {
      format: "camt053",
      content,
    });
    return `/bank/transactions?imported=${result.imported}&skipped=${result.skipped}`;
  });
}

export async function assignTransaction(form: FormData): Promise<void> {
  const back = field(form, "back") || "/bank/transactions";
  const month = field(form, "designationMonth");
  const amountText = field(form, "designationAmount");
  let designation: { month: string; kind: string; amountCents: number }[] | undefined;
  if (month || amountText) {
    const amountCents = parseEuroToCents(amountText);
    if (!month || !amountCents) invalid(back, ["designation"]);
    designation = [{ month, kind: field(form, "designationKind"), amountCents }];
  }
  await submit(back, async () => {
    await api("POST", `/bank-transactions/${field(form, "transactionId")}/assign`, {
      tenancyId: field(form, "tenancyId"),
      ...(designation ? { designation } : {}),
    });
  });
}

export async function postTransaction(form: FormData): Promise<void> {
  const back = field(form, "back") || "/bank/transactions";
  await submit(back, async () => {
    await api("POST", `/bank-transactions/${field(form, "transactionId")}/post`, {
      accountCode: field(form, "accountCode"),
      propertyId: field(form, "propertyId") || null,
    });
  });
}

export async function undoAssignment(form: FormData): Promise<void> {
  const back = field(form, "back") || "/bank/transactions";
  await submit(back, async () => {
    await api("POST", `/transaction-assignments/${field(form, "assignmentId")}/undo`);
  });
}
