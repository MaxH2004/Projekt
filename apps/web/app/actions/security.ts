"use server";

import type { ErrorCode, RecoveryCodesResponse, TotpSetupResponse } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { api, ApiFailure } from "../../lib/api";

export type TotpState =
  | { readonly step: "start"; readonly error?: ErrorCode }
  | { readonly step: "confirm"; readonly setup: TotpSetupResponse; readonly error?: ErrorCode }
  | { readonly step: "codes"; readonly recoveryCodes: readonly string[] };

async function attempt<T>(fn: () => Promise<T>): Promise<T | { error: ErrorCode }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiFailure) return { error: err.body.code };
    throw err;
  }
}

/** Creates a new secret; it takes effect only after `confirmTotp`. */
export async function startTotp(): Promise<TotpState> {
  const result = await attempt(() => api<TotpSetupResponse>("POST", "/auth/totp/setup"));
  return "error" in result ? { step: "start", error: result.error } : { step: "confirm", setup: result };
}

/** Switches two-factor authentication on; the first recovery codes are shown once. */
export async function confirmTotp(state: TotpState, form: FormData): Promise<TotpState> {
  if (state.step !== "confirm") return state;
  const result = await attempt(() => api<RecoveryCodesResponse>("POST", "/auth/totp/enable", { code: String(form.get("code") ?? "").trim() }));
  if ("error" in result) return { ...state, error: result.error };
  // No revalidation here: the page would re-render as "enabled" and the codes, shown only once, would be lost.
  return { step: "codes", recoveryCodes: result.recoveryCodes };
}

export type CodesState = { readonly recoveryCodes?: readonly string[]; readonly error?: ErrorCode; readonly done?: boolean };

/** New recovery codes; the old ones stop working. */
export async function renewRecoveryCodes(_state: CodesState, form: FormData): Promise<CodesState> {
  const result = await attempt(() => api<RecoveryCodesResponse>("POST", "/auth/totp/recovery-codes", { code: String(form.get("code") ?? "").trim() }));
  return "error" in result ? { error: result.error } : { recoveryCodes: result.recoveryCodes };
}

export async function disableTotp(_state: CodesState, form: FormData): Promise<CodesState> {
  const result = await attempt(async () => {
    await api<void>("POST", "/auth/totp/disable", { password: String(form.get("password") ?? ""), code: String(form.get("code") ?? "").trim() });
    return { ok: true } as const;
  });
  if ("error" in result) return { error: result.error };
  revalidatePath("/settings");
  return { done: true };
}
