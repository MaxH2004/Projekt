import { oauthProviderSchema, type OAuthStartResponse } from "@hv/contracts";
import { NextResponse } from "next/server";
import { apiRequest, readError } from "../../../../lib/api";
import { getLocale } from "../../../../lib/locale";

function publicOrigin(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (proto && host) return `${proto}://${host}`;
  return url.origin;
}

/** Starts an OAuth 2.0 / OIDC login, registration, or account-linking redirect to the chosen provider. */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider: rawProvider } = await params;
  const parsed = oauthProviderSchema.safeParse(rawProvider);
  const origin = publicOrigin(request);
  const isLink = new URL(request.url).searchParams.get("mode") === "link";
  const fallback = isLink ? "/account" : "/login";

  if (!parsed.success) {
    return NextResponse.redirect(new URL(`${fallback}?oauthError=oauth_provider_not_configured`, origin), 302);
  }
  const provider = parsed.data;
  const redirectUri = `${origin}/auth/oauth/${provider}/callback`;
  const locale = await getLocale();

  const res = await apiRequest("POST", `/auth/oauth/${provider}/start`, { redirectUri, locale, link: isLink });
  if (!res.ok) {
    const error = await readError(res);
    return NextResponse.redirect(new URL(`${fallback}?oauthError=${encodeURIComponent(error.code)}`, origin), 302);
  }
  const { authorizationUrl } = (await res.json()) as OAuthStartResponse;
  return NextResponse.redirect(authorizationUrl, 302);
}
