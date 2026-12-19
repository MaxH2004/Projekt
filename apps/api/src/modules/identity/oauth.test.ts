import { createHash, generateKeyPairSync, sign, verify, type JsonWebKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { normalizeClientKey } from "../../common/rate-limit.js";
import {
  buildAuthorizationUrl,
  configuredOAuthProviders,
  createAppleClientSecret,
  generatePkce,
  validateOAuthRedirectUri,
  verifyOidcIdToken,
} from "./oauth.js";

function makeJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  alg: "RS256" | "ES256",
): string {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const input = `${h}.${p}`;
  const sig =
    alg === "ES256"
      ? sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" })
      : sign("sha256", Buffer.from(input), privateKey);
  return `${input}.${sig.toString("base64url")}`;
}

describe("OAuth / OIDC quick login helpers", () => {
  it("generates a valid S256 PKCE verifier and challenge", () => {
    const pkce = generatePkce();
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(43);
    expect(createHash("sha256").update(pkce.verifier).digest("base64url")).toBe(pkce.challenge);
  });

  it("lists only configured providers and builds provider authorization URLs", () => {
    const cfg = {
      google: { clientId: "g-id", clientSecret: "g-sec" },
      apple: { clientId: "a-id", teamId: "T123", keyId: "K123", privateKey: "unused-here" },
      microsoft: { clientId: "m-id", clientSecret: "m-sec", tenant: "common" },
    };
    expect(configuredOAuthProviders(cfg)).toEqual(["google", "apple", "microsoft"]);
    expect(configuredOAuthProviders({})).toEqual([]);

    const gUrl = new URL(
      buildAuthorizationUrl("google", cfg, {
        state: "st1",
        nonce: "no1",
        codeChallenge: "ch1",
        redirectUri: "https://app.example/auth/oauth/google/callback",
      }),
    );
    expect(gUrl.origin).toBe("https://accounts.google.com");
    expect(gUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(gUrl.searchParams.get("nonce")).toBe("no1");

    const aUrl = new URL(
      buildAuthorizationUrl("apple", cfg, {
        state: "st2",
        nonce: "no2",
        codeChallenge: "ch2",
        redirectUri: "https://app.example/auth/oauth/apple/callback",
      }),
    );
    expect(aUrl.origin).toBe("https://appleid.apple.com");
    expect(aUrl.searchParams.get("response_mode")).toBe("form_post");
  });

  it("signs a valid ES256 Apple client_secret JWT", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = createAppleClientSecret({ clientId: "com.example.web", teamId: "TEAM123", keyId: "KEY456", privateKey: pem }, 1_700_000_000);
    const [h, p, s] = jwt.split(".") as [string, string, string];
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    expect(header).toEqual({ alg: "ES256", kid: "KEY456", typ: "JWT" });
    expect(payload).toEqual({ iss: "TEAM123", iat: 1_700_000_000, exp: 1_700_000_300, aud: "https://appleid.apple.com", sub: "com.example.web" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("verifies RS256 and ES256 OIDC ID tokens and rejects tampered or invalid claims", async () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaJwk = { ...(rsa.publicKey.export({ format: "jwk" }) as JsonWebKey), kid: "rsa-1", use: "sig" };
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const ecJwk = { ...(ec.publicKey.export({ format: "jwk" }) as JsonWebKey), kid: "ec-1", use: "sig" };
    const resolveKeys = async () => [rsaJwk, ecJwk];

    const now = 1_700_000_000;
    const validRsa = makeJwt(
      { alg: "RS256", kid: "rsa-1" },
      { iss: "https://accounts.google.com", aud: "client-1", exp: now + 600, nonce: "nonce-1", sub: "sub-123", email: "User@Example.com", email_verified: true, name: "Max" },
      rsa.privateKey,
      "RS256",
    );
    const profile = await verifyOidcIdToken(validRsa, {
      jwksUrl: "https://example.invalid/jwks",
      expectedAudience: "client-1",
      expectedNonce: "nonce-1",
      validateIssuer: (iss) => iss === "https://accounts.google.com",
      nowSeconds: now,
      resolveKeys,
    });
    expect(profile).toEqual({ subject: "sub-123", email: "user@example.com", emailVerified: true, name: "Max" });

    const validEc = makeJwt(
      { alg: "ES256", kid: "ec-1" },
      { iss: "https://appleid.apple.com", aud: "apple-client", exp: now + 600, nonce: "nonce-2", sub: "apple-sub", email: "a@icloud.com", email_verified: "true" },
      ec.privateKey,
      "ES256",
    );
    const appleProfile = await verifyOidcIdToken(validEc, {
      jwksUrl: "https://example.invalid/jwks",
      expectedAudience: "apple-client",
      expectedNonce: "nonce-2",
      validateIssuer: (iss) => iss === "https://appleid.apple.com",
      nowSeconds: now,
      resolveKeys,
    });
    expect(appleProfile.email).toBe("a@icloud.com");

    // Reject wrong nonce
    await expect(
      verifyOidcIdToken(validRsa, {
        jwksUrl: "https://example.invalid/jwks",
        expectedAudience: "client-1",
        expectedNonce: "wrong-nonce",
        validateIssuer: () => true,
        nowSeconds: now,
        resolveKeys,
      }),
    ).rejects.toThrow();

    // Reject expired token
    await expect(
      verifyOidcIdToken(validRsa, {
        jwksUrl: "https://example.invalid/jwks",
        expectedAudience: "client-1",
        expectedNonce: "nonce-1",
        validateIssuer: () => true,
        nowSeconds: now + 700,
        resolveKeys,
      }),
    ).rejects.toThrow();

    // Reject unverified email
    const unverified = makeJwt(
      { alg: "RS256", kid: "rsa-1" },
      { iss: "https://accounts.google.com", aud: "client-1", exp: now + 600, nonce: "nonce-1", sub: "sub-123", email: "u@example.com", email_verified: false },
      rsa.privateKey,
      "RS256",
    );
    await expect(
      verifyOidcIdToken(unverified, {
        jwksUrl: "https://example.invalid/jwks",
        expectedAudience: "client-1",
        expectedNonce: "nonce-1",
        validateIssuer: () => true,
        nowSeconds: now,
        resolveKeys,
      }),
    ).rejects.toThrow();
  });
});

describe("normalizeClientKey", () => {
  it("normalizes IPv6 case, zone identifiers, and IPv4-mapped IPv6 addresses", () => {
    expect(normalizeClientKey("::FFFF:192.0.2.1")).toBe("192.0.2.1");
    expect(normalizeClientKey("2001:DB8:0:1::ABCD")).toBe("2001:0db8:0000:0001::/64");
    expect(normalizeClientKey("2001:db8:0:1::1234")).toBe("2001:0db8:0000:0001::/64");
    expect(normalizeClientKey("fe80::1%eth0")).toBe("fe80:0000:0000:0000::/64");
  });
});

describe("validateOAuthRedirectUri", () => {
  it("accepts exact http(s) provider callback paths and enforces PUBLIC_ORIGIN when set", () => {
    expect(() => validateOAuthRedirectUri("google", "https://app.example.com/auth/oauth/google/callback", "https://app.example.com")).not.toThrow();
    expect(() => validateOAuthRedirectUri("apple", "http://127.0.0.1:3000/auth/oauth/apple/callback")).not.toThrow();

    expect(() => validateOAuthRedirectUri("google", "https://evil.example/auth/oauth/google/callback", "https://app.example.com")).toThrow();
    expect(() => validateOAuthRedirectUri("google", "https://app.example.com/auth/oauth/apple/callback", "https://app.example.com")).toThrow();
    expect(() => validateOAuthRedirectUri("google", "https://app.example.com/auth/oauth/google/callback?next=https://evil.example")).toThrow();
    expect(() => validateOAuthRedirectUri("google", "https://app.example.com/auth/oauth/google/callback#frag")).toThrow();
    expect(() => validateOAuthRedirectUri("google", "javascript:alert(1)")).toThrow();
    expect(() => validateOAuthRedirectUri("google", "not-a-url")).toThrow();
  });
});
