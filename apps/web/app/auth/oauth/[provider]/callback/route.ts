import { oauthProviderSchema, type MeResponse, type OAuthCallbackResponse } from "@hv/contracts";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { adoptSession, apiRequest, readError } from "../../../../../lib/api";
import { config } from "../../../../../lib/config";
import { LOCALE_COOKIE } from "../../../../../lib/locale";

function publicOrigin(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (proto && host) return `${proto}://${host}`;
  return url.origin;
}

async function handleCallback(
  request: Request,
  rawProvider: string,
  code: string | null,
  state: string | null,
  providerError: string | null,
): Promise<Response> {
  const origin = publicOrigin(request);
  const parsed = oauthProviderSchema.safeParse(rawProvider);
  if (!parsed.success) {
    return NextResponse.redirect(new URL("/login?oauthError=oauth_provider_not_configured", origin), 303);
  }
  if (providerError || !code || !state) {
    return NextResponse.redirect(new URL("/login?oauthError=oauth_exchange_failed", origin), 303);
  }

  const res = await apiRequest("POST", `/auth/oauth/${parsed.data}/callback`, { code, state });
  if (!res.ok) {
    const error = await readError(res);
    return NextResponse.redirect(new URL(`/login?oauthError=${encodeURIComponent(error.code)}`, origin), 303);
  }

  const body = (await res.json()) as OAuthCallbackResponse;
  if (body.linked) {
    return NextResponse.redirect(new URL("/account?oauth=linked", origin), 303);
  }

  await adoptSession(res);
  const me = await apiRequest("GET", "/auth/me");
  if (me.ok) {
    const { locale } = (await me.json()) as MeResponse;
    (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", secure: config.cookieSecure });
  }
  return NextResponse.redirect(new URL("/", origin), 303);
}

/** Handles OAuth GET callbacks (Google, Microsoft). */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider } = await params;
  const search = new URL(request.url).searchParams;
  return handleCallback(request, provider, search.get("code"), search.get("state"), search.get("error"));
}

/** Handles OAuth POST form_post callbacks (Sign in with Apple). */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider } = await params;
  const form = await request.formData();
  const str = (key: string) => {
    const v = form.get(key);
    return typeof v === "string" ? v : null;
  };
  return handleCallback(request, provider, str("code"), str("state"), str("error"));
}
