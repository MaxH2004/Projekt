"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { adoptSession, ApiFailure, apiRequest, readError, SESSION_COOKIE } from "../../lib/api";
import { config } from "../../lib/config";
import { fields, formAction, type FormState } from "../../lib/form";
import type { MeResponse } from "@hv/contracts";
import { getLocale, LOCALE_COOKIE } from "../../lib/locale";

async function failOn(res: Response): Promise<void> {
  if (res.ok) return;
  const error = await readError(res);
  throw new ApiFailure(res.status, error.code, error.fields);
}

export interface LoginFormState extends FormState {
  readonly requiresTotp?: boolean;
  readonly resetToCredentials?: boolean;
}

export async function login(previous: LoginFormState, data: FormData): Promise<LoginFormState> {
  let errorCode: string | undefined;
  const state = await formAction(previous, async () => {
    const f = fields(data);
    // One field for both: six digits from the app (with optional spaces), or a recovery code.
    const rawCode = f.optionalText("totpCode");
    const compact = rawCode?.replace(/\s+/g, "");
    const factor = !compact ? {} : /^\d{6}$/.test(compact) ? { totpCode: compact } : { recoveryCode: compact };
    const res = await apiRequest("POST", "/auth/login", { email: f.text("email"), password: f.rawText("password"), ...factor });
    if (!res.ok) {
      const error = await readError(res);
      errorCode = error.code;
      throw new ApiFailure(res.status, error.code, error.fields);
    }
    await adoptSession(res);
    // The user's stored language wins over this browser's.
    const me = await apiRequest("GET", "/auth/me");
    if (me.ok) {
      const { locale } = (await me.json()) as MeResponse;
      (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", secure: config.cookieSecure });
    }
  });
  if (errorCode === "totp_required") return { requiresTotp: true };
  if (state.error) {
    return {
      ...state,
      resetToCredentials: errorCode === "account_locked" || errorCode === "invalid_credentials",
    };
  }
  redirect("/");
}

export async function register(previous: FormState, data: FormData): Promise<FormState> {
  let verificationSent = false;
  const state = await formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/register", {
      email: f.text("email"),
      password: f.rawText("password"),
      organizationName: f.text("organizationName"),
      locale: await getLocale(),
    });
    await failOn(res);
    if (res.status === 202) {
      verificationSent = true;
      return;
    }
    await adoptSession(res);
  });
  if (state.error) return state;
  if (verificationSent) return state;
  redirect("/");
}

export async function verifyEmailToken(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/email/verify", { token: f.text("token") });
    await failOn(res);
  });
}

export async function resendVerification(previous: FormState): Promise<FormState> {
  return formAction(previous, async () => {
    const res = await apiRequest("POST", "/auth/email/resend-verification");
    await failOn(res);
  });
}

export async function requestPasswordReset(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/password-reset/request", { email: f.text("email") });
    await failOn(res);
  });
}

export async function confirmPasswordReset(previous: FormState, data: FormData): Promise<FormState> {
  return formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/password-reset/confirm", {
      token: f.text("token"),
      newPassword: f.rawText("newPassword"),
    });
    await failOn(res);
  });
}

export async function logout(): Promise<void> {
  await apiRequest("POST", "/auth/logout");
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}
