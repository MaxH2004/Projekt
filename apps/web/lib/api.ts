import type { ErrorCode, ErrorResponse } from "@hv/contracts";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { config } from "./config";
import { resolvePublicOrigin } from "./origin";

/** Cookie of the interface that carries the API session token. */
export const SESSION_COOKIE = "session";

/** An error answer of the API. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly fields: readonly string[] = [],
  ) {
    super(`API answered ${status} ${code}`);
    this.name = "ApiFailure";
  }
}

/** Raw request to the API with the user's session. Never called from the browser. */
export async function apiRequest(method: string, path: string, body?: unknown): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // The client's address as the reverse proxy reported it, so the API can
  // rate-limit per client and not per web server (see TRUST_PROXY there).
  const h = await headers();
  const forwardedFor = h.get("x-forwarded-for");
  let forwardedProto: string | undefined;
  let forwardedHost: string | undefined;
  try {
    const publicOrigin = new URL(resolvePublicOrigin(h));
    forwardedProto = publicOrigin.protocol.slice(0, -1);
    forwardedHost = publicOrigin.host;
  } catch {
    // ignore malformed origin
  }
  return fetch(`${config.apiUrl}${path}`, {
    method,
    cache: "no-store",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { cookie: `session=${token}` } : {}),
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
      ...(forwardedProto && forwardedHost ? { "x-forwarded-proto": forwardedProto, "x-forwarded-host": forwardedHost } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/**
 * Calls the API and returns the parsed answer. Without a valid session the
 * user is sent to the login page; other errors throw ApiFailure.
 */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await apiRequest(method, path, body);
  if (res.status === 401) {
    const error = await readError(res);
    if (error.code === "unauthenticated") redirect("/login");
    throw new ApiFailure(res.status, error.code, error.fields);
  }
  if (!res.ok) {
    const error = await readError(res);
    throw new ApiFailure(res.status, error.code, error.fields);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const apiGet = <T>(path: string) => api<T>("GET", path);

/** Returns the parsed response when authenticated, or null on 401 without redirecting. */
export async function apiGetOptional<T>(path: string): Promise<T | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const res = await apiRequest("GET", path);
  if (res.status === 401) return null;
  if (!res.ok) {
    const error = await readError(res);
    throw new ApiFailure(res.status, error.code, error.fields);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T | null;
}

/** Sends a file as the raw body. Errors throw ApiFailure like `api`. */
export async function apiUpload<T>(path: string, bytes: ArrayBuffer): Promise<T> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const forwardedFor = (await headers()).get("x-forwarded-for");
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: "POST",
    cache: "no-store",
    headers: {
      "content-type": "application/octet-stream",
      ...(token ? { cookie: `session=${token}` } : {}),
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
    body: bytes,
  });
  if (res.status === 401) {
    const error = await readError(res);
    if (error.code === "unauthenticated") redirect("/login");
    throw new ApiFailure(res.status, error.code, error.fields);
  }
  if (!res.ok) {
    const error = await readError(res);
    throw new ApiFailure(res.status, error.code, error.fields);
  }
  return (await res.json()) as T;
}

export async function readError(res: Response): Promise<ErrorResponse> {
  try {
    const body = (await res.json()) as Partial<ErrorResponse>;
    if (typeof body.code === "string") return { code: body.code, fields: body.fields ?? [] };
  } catch {
    // fall through
  }
  throw new Error(`API answered ${res.status} without an error code`);
}

/** Takes the session token from the API's Set-Cookie header and stores it in the interface's cookie. */
export async function adoptSession(res: Response): Promise<void> {
  const match = /(?:^|,\s*)session=([^;]*);[^,]*Max-Age=(\d+)/i.exec(res.headers.get("set-cookie") ?? "");
  if (!match) throw new Error("API answered without a session cookie");
  (await cookies()).set(SESSION_COOKIE, match[1]!, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    path: "/",
    maxAge: Number(match[2]),
  });
}
