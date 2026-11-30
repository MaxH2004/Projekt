import type { MeResponse } from "@hv/contracts";
import { cookies } from "next/headers";
import { apiRaw, SESSION_COOKIE } from "./api";

/** The logged-in user, or null. Does not redirect, so it can be used on public pages. */
export async function currentUser(): Promise<MeResponse | null> {
  if (!(await cookies()).get(SESSION_COOKIE)) return null;
  const res = await apiRaw("GET", "/auth/me");
  return res.ok ? ((await res.json()) as MeResponse) : null;
}

/** Stores the session token the API issued, in the web server's own cookie. */
export async function storeSession(token: string, maxAgeSeconds: number): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: maxAgeSeconds,
  });
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
