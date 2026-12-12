"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { adoptSession, ApiFailure, apiRequest, readError, RECOVERY_CODES_COOKIE, SESSION_COOKIE, TOTP_SETUP_COOKIE } from "../../lib/api";
import { fields, formAction, type FormState } from "../../lib/form";
import type { MeResponse } from "@hv/contracts";
import { getLocale, LOCALE_COOKIE } from "../../lib/locale";

async function failOn(res: Response): Promise<void> {
  if (res.ok) return;
  const error = await readError(res);
  throw new ApiFailure(res.status, error.code, error.fields);
}

export async function login(previous: FormState, data: FormData): Promise<FormState> {
  const state = await formAction(previous, async () => {
    const f = fields(data);
    // One field for both: six digits from the app (with optional spaces), or a recovery code.
    const rawCode = f.optionalText("totpCode");
    const compact = rawCode?.replace(/\s+/g, "");
    const factor = !compact ? {} : /^\d{6}$/.test(compact) ? { totpCode: compact } : { recoveryCode: compact };
    const res = await apiRequest("POST", "/auth/login", { email: f.text("email"), password: f.text("password"), ...factor });
    await failOn(res);
    await adoptSession(res);
    // The user's stored language wins over this browser's.
    const me = await apiRequest("GET", "/auth/me");
    if (me.ok) {
      const { locale } = (await me.json()) as MeResponse;
      (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    }
  });
  if (state.error) return state;
  redirect("/");
}

export async function register(previous: FormState, data: FormData): Promise<FormState> {
  const state = await formAction(previous, async () => {
    const f = fields(data);
    const res = await apiRequest("POST", "/auth/register", {
      email: f.text("email"),
      password: f.text("password"),
      organizationName: f.text("organizationName"),
      locale: await getLocale(),
    });
    await failOn(res);
    await adoptSession(res);
  });
  if (state.error) return state;
  redirect("/");
}

export async function logout(): Promise<void> {
  await apiRequest("POST", "/auth/logout");
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  jar.delete({ name: TOTP_SETUP_COOKIE, path: "/account" });
  jar.delete({ name: RECOVERY_CODES_COOKIE, path: "/account" });
  redirect("/login");
}
