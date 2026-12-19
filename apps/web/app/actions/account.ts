"use server";

import type { EmailActionResponse, OAuthProvider, OAuthStartResponse, RecoveryCodesResponse, TotpSetupResponse } from "@hv/contracts";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { adoptSession, api, ApiFailure, apiRequest, readError } from "../../lib/api";
import { fields, formAction, type FormState } from "../../lib/form";
import { getLocale, getTranslate } from "../../lib/locale";
import { resolvePublicOrigin } from "../../lib/origin";

export interface TotpSetupResult extends FormState {
  readonly setup?: TotpSetupResponse & { readonly qrSvg: string };
}

export interface RecoveryCodesResult extends FormState {
  readonly codes?: readonly string[];
}

export async function startTotpSetup(previous: TotpSetupResult, data: FormData): Promise<TotpSetupResult> {
  let setup: (TotpSetupResponse & { readonly qrSvg: string }) | undefined;
  const state = await formAction(previous, async () => {
    const res = await api<TotpSetupResponse>("POST", "/auth/totp/setup", { password: fields(data).rawText("password") });
    const qrSvg = await QRCode.toString(res.uri, { type: "svg", margin: 1, width: 200 });
    setup = { ...res, qrSvg };
  });
  return setup ? { ...state, setup } : state;
}

export async function enableTotp(previous: RecoveryCodesResult, data: FormData): Promise<RecoveryCodesResult> {
  let codes: readonly string[] | undefined;
  const state = await formAction(previous, async () => {
    const code = fields(data).text("code").replace(/\s+/g, "");
    codes = (await api<RecoveryCodesResponse>("POST", "/auth/totp/enable", { code })).codes;
    revalidatePath("/account");
  });
  return codes ? { ...state, codes } : state;
}

/** Optional second factor read from the shared `code` input when 2FA is active. */
function optionalFactor(raw: string | null) {
  const code = raw?.replace(/\s+/g, "");
  return !code ? {} : /^\d{6}$/.test(code) ? { totpCode: code } : { recoveryCode: code };
}

/** Password plus either a code from the app or a recovery code, from one field. */
function confirmation(data: FormData) {
  const f = fields(data);
  const code = f.text("code").replace(/\s+/g, "");
  return { password: f.rawText("password"), ...(/^\d{6}$/.test(code) ? { totpCode: code } : { recoveryCode: code }) };
}

export async function regenerateRecoveryCodes(previous: RecoveryCodesResult, data: FormData): Promise<RecoveryCodesResult> {
  let codes: readonly string[] | undefined;
  const state = await formAction(previous, async () => {
    codes = (await api<RecoveryCodesResponse>("POST", "/auth/totp/recovery-codes", confirmation(data))).codes;
    revalidatePath("/account");
  });
  return codes ? { ...state, codes } : state;
}

export async function disableTotp(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("POST", "/auth/totp/disable", confirmation(data));
    revalidatePath("/account");
  });
}

export async function changePassword(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const currentRaw = data.get("currentPassword");
    const currentPassword = typeof currentRaw === "string" && currentRaw.length > 0 ? currentRaw : undefined;
    const res = await apiRequest("POST", "/auth/password", {
      ...(currentPassword ? { currentPassword } : {}),
      newPassword: f.rawText("newPassword"),
      ...optionalFactor(f.optionalText("code")),
    });
    if (!res.ok) {
      const error = await readError(res);
      throw new ApiFailure(res.status, error.code, error.fields);
    }
    await adoptSession(res);
    revalidatePath("/account");
  });
}

export async function linkOAuthProvider(provider: OAuthProvider): Promise<void> {
  const origin = resolvePublicOrigin(await headers());
  const redirectUri = `${origin}/auth/oauth/${provider}/callback`;
  const res = await apiRequest("POST", `/auth/oauth/${provider}/start`, {
    redirectUri,
    locale: await getLocale(),
    link: true,
  });
  if (!res.ok) {
    const error = await readError(res);
    redirect(`/account?oauthError=${encodeURIComponent(error.code)}`);
  }
  const { authorizationUrl } = (await res.json()) as OAuthStartResponse;
  redirect(authorizationUrl);
}

export async function unlinkOAuthProvider(provider: OAuthProvider, previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    await api("DELETE", `/auth/oauth/${provider}`);
    revalidatePath("/account");
  });
}

export async function changeEmail(previous: FormState, data: FormData): Promise<FormState> {
  let message: string | undefined;
  const state = await formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/email", {
      password: f.rawText("password"),
      email: f.text("email"),
      ...optionalFactor(f.optionalText("code")),
    });
    if (!res.ok) {
      const error = await readError(res);
      throw new ApiFailure(res.status, error.code, error.fields);
    }
    if (res.status === 200) {
      const body = (await res.json()) as EmailActionResponse;
      if (body.pendingConfirmation) {
        message = (await getTranslate()).t("account.emailChangePending");
        revalidatePath("/account");
        return;
      }
    }
    await adoptSession(res);
    revalidatePath("/account");
  });
  return message ? { ...state, message } : state;
}

export async function saveOrganizationDetails(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    await api("PUT", "/organization/details", {
      street: f.optionalText("street"),
      postalCode: f.optionalText("postalCode"),
      city: f.optionalText("city"),
      accountHolder: f.optionalText("accountHolder"),
      iban: f.optionalText("iban"),
      autoGenerateCharges: data.get("autoGenerateCharges") === "true",
    });
    revalidatePath("/account");
  });
}

export async function renameOrganization(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    await api("PUT", "/organization/name", { name: fields(data).text("name") });
    revalidatePath("/", "layout");
  });
}
