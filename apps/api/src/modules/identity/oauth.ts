import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type JsonWebKey } from "node:crypto";
import type { OAuthProvider } from "@hv/contracts";
import { ApiError } from "../../common/api-error.js";
import type { OAuthAppleConfig, OAuthConfig } from "../../common/config.js";

/** Verified identity extracted from a provider's signed OIDC ID token. */
export interface VerifiedOAuthProfile {
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly name?: string;
}

export interface OAuthExchangeInput {
  readonly provider: OAuthProvider;
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expectedNonce: string;
}

export type OAuthExchangeFn = (input: OAuthExchangeInput) => Promise<VerifiedOAuthProfile>;

interface JwkWithMeta extends JsonWebKey {
  readonly kid?: string;
  readonly alg?: string;
  readonly use?: string;
}

interface JwksCacheEntry {
  readonly keys: readonly JwkWithMeta[];
  readonly expiresAt: number;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
const jwksCache = new Map<string, JwksCacheEntry>();

/** Validates that an OAuth callback redirectUri uses http(s), matches the provider callback path, and matches PUBLIC_ORIGIN when configured. */
export function validateOAuthRedirectUri(provider: OAuthProvider, redirectUri: string, allowedOrigin?: string): void {
  let parsed: URL;
  try {
    parsed = new URL(redirectUri);
  } catch {
    throw new ApiError("validation_failed", ["redirectUri"]);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ApiError("validation_failed", ["redirectUri"]);
  }
  if (parsed.pathname !== `/auth/oauth/${provider}/callback` || parsed.search !== "" || parsed.hash !== "") {
    throw new ApiError("validation_failed", ["redirectUri"]);
  }
  if (allowedOrigin && parsed.origin !== allowedOrigin) {
    throw new ApiError("validation_failed", ["redirectUri"]);
  }
}

/** Generates a 256-bit base64url PKCE code_verifier and its S256 code_challenge. */
export function generatePkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Returns the list of OAuth providers that have complete credentials configured. */
export function configuredOAuthProviders(config?: OAuthConfig): OAuthProvider[] {
  if (!config) return [];
  const providers: OAuthProvider[] = [];
  if (config.google) providers.push("google");
  if (config.apple) providers.push("apple");
  if (config.microsoft) providers.push("microsoft");
  return providers;
}

/** Builds the provider's OAuth 2.0 / OIDC authorization URL with PKCE S256, state, and nonce. */
export function buildAuthorizationUrl(
  provider: OAuthProvider,
  config: OAuthConfig | undefined,
  params: { readonly state: string; readonly nonce: string; readonly codeChallenge: string; readonly redirectUri: string },
): string {
  switch (provider) {
    case "google": {
      const cfg = config?.google;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.searchParams.set("client_id", cfg.clientId);
      url.searchParams.set("redirect_uri", params.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("state", params.state);
      url.searchParams.set("nonce", params.nonce);
      url.searchParams.set("code_challenge", params.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("prompt", "select_account");
      return url.toString();
    }
    case "apple": {
      const cfg = config?.apple;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      const url = new URL("https://appleid.apple.com/auth/authorize");
      url.searchParams.set("client_id", cfg.clientId);
      url.searchParams.set("redirect_uri", params.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("response_mode", "form_post");
      url.searchParams.set("scope", "name email");
      url.searchParams.set("state", params.state);
      url.searchParams.set("nonce", params.nonce);
      url.searchParams.set("code_challenge", params.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    }
    case "microsoft": {
      const cfg = config?.microsoft;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      const tenant = encodeURIComponent(cfg.tenant || "common");
      const url = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
      url.searchParams.set("client_id", cfg.clientId);
      url.searchParams.set("redirect_uri", params.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("state", params.state);
      url.searchParams.set("nonce", params.nonce);
      url.searchParams.set("code_challenge", params.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("prompt", "select_account");
      return url.toString();
    }
  }
}

/** Signs a short-lived ES256 client_secret JWT required by Sign in with Apple. */
export function createAppleClientSecret(cfg: OAuthAppleConfig, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: cfg.keyId, typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: cfg.teamId,
      iat: nowSeconds,
      exp: nowSeconds + 300,
      aud: "https://appleid.apple.com",
      sub: cfg.clientId,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const privateKey = createPrivateKey(cfg.privateKey);
  const signature = sign("sha256", Buffer.from(signingInput), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${signingInput}.${signature}`;
}

/** Exchanges an authorization code for tokens and cryptographically verifies the OIDC ID token. */
export async function exchangeOAuthCode(config: OAuthConfig | undefined, input: OAuthExchangeInput): Promise<VerifiedOAuthProfile> {
  const endpoints = providerEndpoints(input.provider, config);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: endpoints.clientId,
    client_secret: endpoints.clientSecret,
    code_verifier: input.codeVerifier,
  });

  let tokenRes: Response;
  try {
    tokenRes = await fetch(endpoints.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError("oauth_exchange_failed");
  }
  if (!tokenRes.ok) throw new ApiError("oauth_exchange_failed");

  const tokenJson = (await tokenRes.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!tokenJson || typeof tokenJson.id_token !== "string") throw new ApiError("oauth_exchange_failed");

  return verifyOidcIdToken(tokenJson.id_token, {
    jwksUrl: endpoints.jwksUrl,
    expectedAudience: endpoints.clientId,
    expectedNonce: input.expectedNonce,
    validateIssuer: endpoints.validateIssuer,
  });
}

function providerEndpoints(provider: OAuthProvider, config: OAuthConfig | undefined) {
  switch (provider) {
    case "google": {
      const cfg = config?.google;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      return {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        tokenUrl: "https://oauth2.googleapis.com/token",
        jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
        validateIssuer: (iss: string) => iss === "https://accounts.google.com" || iss === "accounts.google.com",
      };
    }
    case "apple": {
      const cfg = config?.apple;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      return {
        clientId: cfg.clientId,
        clientSecret: createAppleClientSecret(cfg),
        tokenUrl: "https://appleid.apple.com/auth/token",
        jwksUrl: "https://appleid.apple.com/auth/keys",
        validateIssuer: (iss: string) => iss === "https://appleid.apple.com",
      };
    }
    case "microsoft": {
      const cfg = config?.microsoft;
      if (!cfg) throw new ApiError("oauth_provider_not_configured");
      const tenant = encodeURIComponent(cfg.tenant || "common");
      return {
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
        jwksUrl: `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`,
        validateIssuer: (iss: string) => /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]+\/v2\.0$/i.test(iss),
      };
    }
  }
}

async function fetchJwks(jwksUrl: string, forceRefresh = false): Promise<readonly JwkWithMeta[]> {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.keys;
  let res: Response;
  try {
    res = await fetch(jwksUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ApiError("oauth_exchange_failed");
  }
  if (!res.ok) throw new ApiError("oauth_exchange_failed");
  const body = (await res.json().catch(() => null)) as { keys?: unknown } | null;
  if (!body || !Array.isArray(body.keys)) throw new ApiError("oauth_exchange_failed");
  const keys = body.keys as JwkWithMeta[];
  jwksCache.set(jwksUrl, { keys, expiresAt: Date.now() + JWKS_TTL_MS });
  return keys;
}

/** Verifies an OIDC ID token's signature (RS256/ES256 via JWKS) and standard claims. */
export async function verifyOidcIdToken(
  idToken: string,
  options: {
    readonly jwksUrl: string;
    readonly expectedAudience: string;
    readonly expectedNonce: string;
    readonly validateIssuer: (iss: string) => boolean;
    readonly nowSeconds?: number;
    readonly resolveKeys?: (jwksUrl: string, forceRefresh: boolean) => Promise<readonly JwkWithMeta[]>;
  },
): Promise<VerifiedOAuthProfile> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new ApiError("oauth_exchange_failed");
  const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    payload = JSON.parse(Buffer.from(rawPayload, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new ApiError("oauth_exchange_failed");
  }

  if (header.alg !== "RS256" && header.alg !== "ES256") throw new ApiError("oauth_exchange_failed");

  const getKeys = options.resolveKeys ?? fetchJwks;
  let keys = await getKeys(options.jwksUrl, false);
  let jwk = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig"));
  if (!jwk) {
    keys = await getKeys(options.jwksUrl, true);
    jwk = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === "sig"));
  }
  if (!jwk) throw new ApiError("oauth_exchange_failed");

  const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`);
  const signature = Buffer.from(rawSignature, "base64url");
  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const validSig =
    header.alg === "ES256"
      ? verify("sha256", signingInput, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)
      : verify("sha256", signingInput, publicKey, signature);
  if (!validSig) throw new ApiError("oauth_exchange_failed");

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.iss !== "string" || !options.validateIssuer(payload.iss)) throw new ApiError("oauth_exchange_failed");
  const aud = payload.aud;
  const audMatches = aud === options.expectedAudience || (Array.isArray(aud) && aud.includes(options.expectedAudience));
  if (!audMatches) throw new ApiError("oauth_exchange_failed");
  if (typeof payload.exp !== "number" || payload.exp <= now - 30) throw new ApiError("oauth_exchange_failed");
  if (typeof payload.nonce !== "string" || payload.nonce !== options.expectedNonce) throw new ApiError("oauth_exchange_failed");
  if (typeof payload.sub !== "string" || payload.sub.length === 0) throw new ApiError("oauth_exchange_failed");

  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!email) throw new ApiError("oauth_email_unverified");
  // Apple may return boolean true or string "true"; Microsoft v2 ID tokens for verified emails may omit email_verified.
  const rawVerified = payload.email_verified;
  const emailVerified = rawVerified === true || rawVerified === "true" || (rawVerified === undefined && payload.iss.startsWith("https://login.microsoftonline.com/"));
  if (!emailVerified) throw new ApiError("oauth_email_unverified");

  const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : undefined;
  return { subject: payload.sub, email, emailVerified: true, name };
}
