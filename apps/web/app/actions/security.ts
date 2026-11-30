"use server";

import type { ErrorCode, TotpSetupResponse } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { api, ApiFailure } from "../../lib/api";

export type TotpState =
  | { readonly step: "start"; readonly error?: ErrorCode }
  | { readonly step: "confirm"; readonly setup: TotpSetupResponse; readonly error?: ErrorCode }
  | { readonly step: "done" };

/** Creates a new secret; it takes effect only after `confirmTotp`. */
export async function startTotp(): Promise<TotpState> {
  try {
    return { step: "confirm", setup: await api<TotpSetupResponse>("POST", "/auth/totp/setup") };
  } catch (err) {
    if (err instanceof ApiFailure) return { step: "start", error: err.body.code };
    throw err;
  }
}

export async function confirmTotp(state: TotpState, form: FormData): Promise<TotpState> {
  if (state.step !== "confirm") return state;
  try {
    await api("POST", "/auth/totp/enable", { code: String(form.get("code") ?? "").trim() });
  } catch (err) {
    if (err instanceof ApiFailure) return { ...state, error: err.body.code };
    throw err;
  }
  revalidatePath("/settings");
  return { step: "done" };
}
