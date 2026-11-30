"use server";

import { redirect } from "next/navigation";
import { apiRaw, failureOf, sessionTokenFrom } from "../../lib/api";
import { field, withError } from "../../lib/forms";
import { getLocale } from "../../lib/locale";
import { clearSession, storeSession } from "../../lib/session";

/** Same lifetime as the API's session. */
const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

async function startSession(res: Response, back: string): Promise<never> {
  const token = res.ok ? sessionTokenFrom(res) : null;
  if (!token) {
    const failure = await failureOf(res);
    redirect(withError(back, failure.body.code, failure.body.fields));
  }
  await storeSession(token, SESSION_MAX_AGE);
  redirect("/");
}

export async function login(form: FormData): Promise<void> {
  // One field for both: six digits are a TOTP code, anything else a recovery code.
  const code = field(form, "totpCode");
  const res = await apiRaw("POST", "/auth/login", {
    email: field(form, "email"),
    password: form.get("password") ?? "",
    ...(code ? (/^\d{6}$/.test(code) ? { totpCode: code } : { recoveryCode: code }) : {}),
  });
  await startSession(res, "/login");
}

export async function register(form: FormData): Promise<void> {
  const res = await apiRaw("POST", "/auth/register", {
    email: field(form, "email"),
    password: form.get("password") ?? "",
    organizationName: field(form, "organizationName"),
    locale: await getLocale(),
  });
  await startSession(res, "/register");
}

export async function logout(): Promise<void> {
  await apiRaw("POST", "/auth/logout");
  await clearSession();
  redirect("/login");
}
