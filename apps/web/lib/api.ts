import { ERROR_CODES, type ErrorCode, type ErrorResponse } from "@hv/contracts";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

/**
 * Server-side client for the API. The browser never talks to the API: the
 * web server keeps the session token in its own HttpOnly cookie and forwards
 * it. Only server components and server actions import this file.
 */
const API_URL = process.env.API_URL ?? "http://127.0.0.1:3001";
export const SESSION_COOKIE = "session";

/** An error answer of the API: a code, never a sentence. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorResponse,
  ) {
    super(body.code);
    this.name = "ApiFailure";
  }
}

function toErrorResponse(value: unknown): ErrorResponse {
  const code = (value as { code?: unknown } | null)?.code;
  if (typeof code === "string" && (ERROR_CODES as readonly string[]).includes(code)) {
    const fields = (value as { fields?: unknown }).fields;
    return Array.isArray(fields) ? { code: code as ErrorCode, fields: fields.map(String) } : { code: code as ErrorCode };
  }
  return { code: "conflict" };
}

export async function apiRaw(method: string, path: string, body?: unknown): Promise<Response> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // The API limits login attempts per client address. Next.js fills this header from the
  // connection, or keeps the one set by the reverse proxy in front of it; the API trusts it
  // only from configured proxies (TRUST_PROXY).
  const forwardedFor = (await headers()).get("x-forwarded-for");
  return fetch(`${API_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
}

/** Calls the API. Without a valid session the user is sent to the login page. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await apiRaw(method, path, body);
  if (res.status === 401) redirect("/login");
  if (!res.ok) throw new ApiFailure(res.status, toErrorResponse(await res.json().catch(() => null)));
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const apiGet = <T>(path: string) => api<T>("GET", path);

/** Reads an error answer of a raw call. */
export async function failureOf(res: Response): Promise<ApiFailure> {
  return new ApiFailure(res.status, toErrorResponse(await res.json().catch(() => null)));
}

/** The session token the API set in its Set-Cookie header, or null when it cleared it. */
export function sessionTokenFrom(res: Response): string | null {
  const match = /(?:^|,\s*)session=([^;]*)/.exec(res.headers.get("set-cookie") ?? "");
  return match?.[1] ? match[1] : null;
}
