"use server";

import { DOCUMENT_MAX_BYTES, type DocumentExtractionResult, type DocumentInfo, type DocumentKind } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { api, ApiFailure, apiUpload } from "../../lib/api";
import { assertId, fields, formAction, InvalidInput, type FormState } from "../../lib/form";

const ALLOWED_REVALIDATE_PATH = /^\/(properties|tenancies|expenses)(\/[0-9a-f-]{36})?$/;

function assertRevalidatePath(path: string): string {
  if (!ALLOWED_REVALIDATE_PATH.test(path)) throw new InvalidInput(["path"]);
  return path;
}

export interface DocumentTarget {
  propertyId?: string;
  tenancyId?: string;
  expenseId?: string;
  /** Page to refresh afterwards. */
  path: string;
}

/** Sends one file to the API; also used when an expense is recorded with its receipt. */
export async function sendDocument(file: File, kind: DocumentKind, target: Omit<DocumentTarget, "path">): Promise<DocumentInfo> {
  if (file.size > DOCUMENT_MAX_BYTES) throw new ApiFailure(413, "file_too_large", ["file"]);
  const query = new URLSearchParams({ kind, fileName: file.name || "upload" });
  for (const [key, value] of Object.entries(target)) if (value) query.set(key, assertId(value, key));
  return apiUpload<DocumentInfo>(`/documents/upload?${query}`, await file.arrayBuffer());
}

export async function uploadDocument(target: DocumentTarget, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const { path, ...links } = target;
    const safePath = assertRevalidatePath(path);
    await sendDocument(f.file("file"), f.text("kind") as DocumentKind, links);
    revalidatePath(safePath);
  });
}

export async function deleteDocument(id: string, path: string, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safePath = assertRevalidatePath(path);
    await api("DELETE", `/documents/${safeId}`);
    revalidatePath(safePath);
  });
}

export async function attachReceipt(id: string, path: string, previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const safeId = assertId(id);
    const safePath = assertRevalidatePath(path);
    await api("POST", `/documents/${safeId}/attach`, { expenseId: assertId(fields(data).text("expenseId"), "expenseId") });
    revalidatePath(safePath);
  });
}

export interface ReceiptExtractionState extends FormState {
  readonly extraction?: DocumentExtractionResult;
}

export async function extractReceipt(id: string, previous: ReceiptExtractionState): Promise<ReceiptExtractionState> {
  let extraction: DocumentExtractionResult | undefined;
  const state = await formAction(previous, async () => {
    extraction = await api<DocumentExtractionResult>("POST", `/documents/${assertId(id)}/extract`);
  });
  return extraction ? { ...state, extraction } : state;
}
