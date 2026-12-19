"use client";

import type { Locale } from "@hv/contracts";
import { useActionState } from "react";
import type { ReceiptExtractionState } from "../app/actions/documents";
import type { FormState } from "../lib/form";
import { moneyInput } from "../lib/money";
import { Form } from "./form";

export interface ReceiptExtractorProps {
  documentId: string;
  locale: Locale;
  extractAction: (previous: ReceiptExtractionState) => Promise<ReceiptExtractionState>;
  recordAction: (previous: FormState, data: FormData) => Promise<FormState>;
  accounts: readonly { value: string; label: string }[];
  properties: readonly { value: string; label: string }[];
  categories: readonly { value: string; label: string }[];
  defaultDate: string;
  labels: {
    extract: string;
    extracting: string;
    confirmTitle: string;
    confirmHint: string;
    confirmSubmit: string;
    paidOn: string;
    paidFrom: string;
    bank: string;
    private: string;
    vendor: string;
    description: string;
    account: string;
    property: string;
    amount: string;
    category: string;
    chooseAccount: string;
    costHint: string;
  };
}

export function ReceiptExtractor({
  documentId,
  locale,
  extractAction,
  recordAction,
  accounts,
  properties,
  categories,
  defaultDate,
  labels,
}: ReceiptExtractorProps) {
  const [state, runExtract, pending] = useActionState(extractAction, {});
  const ex = state.extraction;

  return (
    <div className="receipt-extractor">
      <form action={runExtract}>
        <button type="submit" className="secondary" disabled={pending}>
          {pending ? labels.extracting : labels.extract}
        </button>
      </form>
      {state.error ? (
        <p className="form-error" role="alert">
          {state.error.message}
        </p>
      ) : null}
      {ex ? (
        <div className="card callout">
          <h3>{labels.confirmTitle}</h3>
          <p className="muted small">
            {labels.confirmHint}
            {ex.costTypeHint.value ? ` · ${labels.costHint}: ${ex.costTypeHint.value}` : ""}
          </p>
          <Form action={recordAction} submit={labels.confirmSubmit} className="form inline">
            <input type="hidden" name="inboxDocumentId" value={documentId} />
            <label className="field">
              <span>{labels.paidOn}</span>
              <input name="paidOn" type="date" required defaultValue={ex.invoiceDate.value ?? defaultDate} />
            </label>
            <label className="field">
              <span>{labels.paidFrom}</span>
              <select name="paidFrom" defaultValue="bank">
                <option value="bank">{labels.bank}</option>
                <option value="private">{labels.private}</option>
              </select>
            </label>
            <label className="field">
              <span>{labels.vendor}</span>
              <input name="vendor" maxLength={200} defaultValue={ex.supplierName.value ?? ""} />
            </label>
            <label className="field">
              <span>{labels.description}</span>
              <input name="description" maxLength={500} defaultValue={ex.invoiceNumber.value ?? ""} />
            </label>
            <label className="field">
              <span>{labels.account}</span>
              <select name="accountCode_0" required defaultValue="">
                <option value="" disabled>
                  {labels.chooseAccount}
                </option>
                {accounts.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{labels.property}</span>
              <select name="propertyId_0" required defaultValue={properties[0]?.value ?? ""}>
                {properties.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{labels.amount}</span>
              <input
                name="amount_0"
                inputMode="decimal"
                required
                defaultValue={ex.totalCents.value !== null ? moneyInput(ex.totalCents.value, locale) : ""}
              />
            </label>
            <label className="field">
              <span>{labels.category}</span>
              <select name="category_0" defaultValue="">
                {categories.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            {ex.servicePeriodFrom.value && ex.servicePeriodTo.value ? (
              <>
                <input type="hidden" name="servicePeriodFrom_0" value={ex.servicePeriodFrom.value} />
                <input type="hidden" name="servicePeriodTo_0" value={ex.servicePeriodTo.value} />
              </>
            ) : null}
          </Form>
        </div>
      ) : null}
    </div>
  );
}
