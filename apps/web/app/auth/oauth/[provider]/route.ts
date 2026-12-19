import { oauthProviderSchema, type OAuthStartResponse } from "@hv/contracts";
import { NextResponse } from "next/server";
import { apiRequest, readError } from "../../../../lib/api";
import { getLocale } from "../../../../lib/locale";
import { resolvePublicOrigin } from "../../../../lib/origin";

/** Starts an OAuth 2.0 / OIDC login or registration redirect to the chosen provider. */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const { provider: rawProvider } = await params;
  const parsed = oauthProviderSchema.safeParse(rawProvider);
  const origin = resolvePublicOrigin(request.headers, request.url);

  if (!parsed.success) {
    return NextResponse.redirect(new URL("/login?oauthError=oauth_provider_not_configured", origin), 302);
  }
  const provider = parsed.data;
  const redirectUri = `${origin}/auth/oauth/${provider}/callback`;
  const locale = await getLocale();

  const res = await apiRequest("POST", `/auth/oauth/${provider}/start`, { redirectUri, locale, link: false });
  if (!res.ok) {
    const error = await readError(res);
    return NextResponse.redirect(new URL(`/login?oauthError=${encodeURIComponent(error.code)}`, origin), 302);
  }
  const { authorizationUrl } = (await res.json()) as OAuthStartResponse;
  return NextResponse.redirect(authorizationUrl, 302);
}
