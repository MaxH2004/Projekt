import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, sessionCookie, type TestApp } from "../../test-support.js";
import { RateLimiter } from "../../common/rate-limit.js";
import { PG_POOL } from "../../common/tokens.js";
import { IdentityService } from "./identity.service.js";
import { timeStep, totpCode } from "./totp.js";

let api: TestApp;
const password = "a long enough password";
const anna = { email: "anna@example.com", password, organizationName: "Anna Rentals" };

const register = (body: object) => api.request("POST", "/auth/register", { body });
const login = (body: object) => api.request("POST", "/auth/login", { body });
const code = async (res: Response) => ((await res.json()) as { code: string }).code;

const savedOAuthId = process.env.OAUTH_GOOGLE_CLIENT_ID;
const savedOAuthSecret = process.env.OAUTH_GOOGLE_CLIENT_SECRET;

beforeAll(async () => {
  process.env.OAUTH_GOOGLE_CLIENT_ID = "test-google-client-id";
  process.env.OAUTH_GOOGLE_CLIENT_SECRET = "test-google-client-secret";
  api = await createTestApp();
});

afterAll(async () => {
  if (savedOAuthId === undefined) delete process.env.OAUTH_GOOGLE_CLIENT_ID;
  else process.env.OAUTH_GOOGLE_CLIENT_ID = savedOAuthId;
  if (savedOAuthSecret === undefined) delete process.env.OAUTH_GOOGLE_CLIENT_SECRET;
  else process.env.OAUTH_GOOGLE_CLIENT_SECRET = savedOAuthSecret;
  await api.close();
});

describe("registration", () => {
  let cookie: string;

  it("creates organization, user and chart of accounts and logs in", async () => {
    const res = await register({ ...anna, email: " Anna@Example.com ", locale: "fr" });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/; HttpOnly/);
    expect(setCookie).toMatch(/; Secure/);
    expect(setCookie).toMatch(/; SameSite=Lax/);
    cookie = sessionCookie(res);

    const me = await (await api.request("GET", "/auth/me", { cookie })).json();
    expect(me).toMatchObject({ email: "anna@example.com", locale: "fr", organizationName: "Anna Rentals", totpEnabled: false });
    const accounts = await api.sql("SELECT 1 FROM account WHERE tenant_id = $1", [me.organizationId]);
    expect(accounts).toHaveLength(38);
  });

  it("stores neither the password nor the session token in clear", async () => {
    const [user] = await api.sql<{ password_hash: string }>("SELECT password_hash FROM app_user WHERE email = 'anna@example.com'");
    expect(user!.password_hash).not.toContain(password);
    const token = cookie.slice("session=".length);
    const [session] = await api.sql<{ token_hash: Buffer }>("SELECT token_hash FROM session");
    expect(session!.token_hash.equals(createHash("sha256").update(token).digest())).toBe(true);
  });

  it("rejects a second registration with the same e-mail and leaves nothing behind", async () => {
    const res = await register({ ...anna, email: "ANNA@example.com", organizationName: "Duplicate" });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("email_taken");
    expect(await api.sql("SELECT 1 FROM organization WHERE name = 'Duplicate'")).toHaveLength(0);
  });

  it("names the invalid fields", async () => {
    const res = await register({ email: "not-an-email", password: "short", organizationName: " " });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: "validation_failed", fields: ["email", "password", "organizationName"] });
    expect((await register({ ...anna, email: "x@example.com", locale: "en" })).status).toBe(400);
  });
});

describe("sessions", () => {
  it("rejects requests without or with an unknown session", async () => {
    for (const cookie of [undefined, "session=", "session=unknown-token", "other=1"]) {
      const res = await api.request("GET", "/auth/me", { cookie });
      expect(res.status, String(cookie)).toBe(401);
      expect(await code(res)).toBe("unauthenticated");
    }
  });

  it("logs in, and logout ends exactly that session", async () => {
    const first = sessionCookie(await login(anna));
    const second = sessionCookie(await login(anna));
    expect((await api.request("POST", "/auth/logout", { cookie: first })).status).toBe(204);
    expect((await api.request("GET", "/auth/me", { cookie: first })).status).toBe(401);
    expect((await api.request("GET", "/auth/me", { cookie: second })).status).toBe(200);
  });

  it("ignores expired sessions", async () => {
    const cookie = sessionCookie(await login(anna));
    await api.sql("UPDATE session SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [
      createHash("sha256").update(cookie.slice("session=".length)).digest(),
    ]);
    expect((await api.request("GET", "/auth/me", { cookie })).status).toBe(401);
  });

  it("keeps organizations apart", async () => {
    const ben = sessionCookie(await register({ email: "ben@example.com", password, organizationName: "Ben Estates" }));
    const annaMe = await (await api.request("GET", "/auth/me", { cookie: sessionCookie(await login(anna)) })).json();
    const benMe = await (await api.request("GET", "/auth/me", { cookie: ben })).json();
    expect(benMe.organizationName).toBe("Ben Estates");
    expect(benMe.organizationId).not.toBe(annaMe.organizationId);
  });
});

describe("login failures", () => {
  it("answers a wrong password and an unknown e-mail identically", async () => {
    const wrong = await login({ ...anna, password: "wrong password 123" });
    const unknown = await login({ email: "nobody@example.com", password });
    expect([wrong.status, await code(wrong)]).toEqual([401, "invalid_credentials"]);
    expect([unknown.status, await code(unknown)]).toEqual([401, "invalid_credentials"]);
  });

  it("locks the account after five failures in a row, even for the right password", async () => {
    await register({ email: "carl@example.com", password, organizationName: "Carl" });
    const carl = { email: "carl@example.com", password };
    for (let i = 0; i < 4; i++) expect((await login({ ...carl, password: "wrong password 123" })).status).toBe(401);
    // A success before the fifth failure resets the counter.
    expect((await login(carl)).status).toBe(204);
    for (let i = 0; i < 5; i++) expect(await code(await login({ ...carl, password: "wrong password 123" }))).toBe("invalid_credentials");
    const locked = await login(carl);
    expect([locked.status, await code(locked)]).toEqual([429, "account_locked"]);

    await api.sql("UPDATE app_user SET locked_until = now() - interval '1 second' WHERE email = 'carl@example.com'");
    expect((await login(carl)).status).toBe(204);
  });
});

describe("two-factor authentication", () => {
  const dora = { email: "dora@example.com", password };
  let cookie: string;
  let secret: string;
  let clock: number;
  let recoveryCodes: string[];

  beforeAll(async () => {
    cookie = sessionCookie(await register({ ...dora, organizationName: "Dora" }));
    clock = Date.now();
    api.app.get(IdentityService).now = () => clock;
  });

  it("cannot be enabled before setup or with a wrong code, and setup requires the password", async () => {
    expect(await code(await api.request("POST", "/auth/totp/enable", { cookie, body: { code: "123456" } }))).toBe("totp_not_set_up");
    expect((await api.request("POST", "/auth/totp/setup", { cookie, body: {} })).status).toBe(400);
    expect(await code(await api.request("POST", "/auth/totp/setup", { cookie, body: { password: "wrong password 123" } }))).toBe("invalid_credentials");
    const setup = await api.request("POST", "/auth/totp/setup", { cookie, body: { password } });
    expect(setup.status).toBe(200);
    const body = (await setup.json()) as { secret: string; uri: string };
    secret = body.secret;
    expect(body.uri).toContain(`secret=${secret}`);
    expect(body.uri).toContain("dora%40example.com");

    const wrong = totpCode(secret, timeStep(clock) + 10);
    expect(await code(await api.request("POST", "/auth/totp/enable", { cookie, body: { code: wrong } }))).toBe("invalid_totp");
    // Not active yet: login still works with the password alone.
    expect((await login(dora)).status).toBe(204);
  });

  it("stores the secret encrypted with v2 AAD", async () => {
    const [user] = await api.sql<{ totp_secret: string }>("SELECT totp_secret FROM app_user WHERE email = 'dora@example.com'");
    expect(user!.totp_secret).toMatch(/^v2\./);
    expect(user!.totp_secret).not.toContain(secret);
  });

  it("is required at login once enabled", async () => {
    const enable = await api.request("POST", "/auth/totp/enable", { cookie, body: { code: totpCode(secret, timeStep(clock)) } });
    expect(enable.status).toBe(200);
    recoveryCodes = ((await enable.json()) as { codes: string[] }).codes;
    expect(recoveryCodes).toHaveLength(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect((await (await api.request("GET", "/auth/me", { cookie })).json()).totpEnabled).toBe(true);

    const withoutCode = await login(dora);
    expect([withoutCode.status, await code(withoutCode)]).toEqual([401, "totp_required"]);
    expect(await code(await login({ ...dora, password: "wrong password 123", totpCode: "000000" }))).toBe("invalid_credentials");
  });

  it("refuses to reuse a code and accepts the next one", async () => {
    // The code used to enable two-factor authentication is spent.
    expect(await code(await login({ ...dora, totpCode: totpCode(secret, timeStep(clock)) }))).toBe("invalid_totp");
    clock += 30_000;
    const fresh = totpCode(secret, timeStep(clock));
    expect((await login({ ...dora, totpCode: fresh })).status).toBe(204);
    expect(await code(await login({ ...dora, totpCode: fresh }))).toBe("invalid_totp");
  });

  it("cannot be set up again once enabled", async () => {
    expect(await code(await api.request("POST", "/auth/totp/setup", { cookie, body: { password } }))).toBe("totp_already_enabled");
  });

  it("accepts each recovery code once, in any case and without dashes", async () => {
    const [first, second] = recoveryCodes;
    const [stored] = await api.sql<{ code_hash: Buffer }>("SELECT code_hash FROM recovery_code LIMIT 1");
    expect(stored!.code_hash).toHaveLength(32);
    expect((await login({ ...dora, recoveryCode: first!.toLowerCase().replace(/-/g, "") })).status).toBe(204);
    expect(await code(await login({ ...dora, recoveryCode: first }))).toBe("invalid_totp");
    expect((await login({ ...dora, recoveryCode: second })).status).toBe(204);
  });

  it("replaces recovery codes only with password and second factor", async () => {
    clock += 30_000;
    const wrongPassword = await api.request("POST", "/auth/totp/recovery-codes", { cookie, body: { password: "wrong password 123", totpCode: totpCode(secret, timeStep(clock)) } });
    expect(await code(wrongPassword)).toBe("invalid_credentials");
    const res = await api.request("POST", "/auth/totp/recovery-codes", { cookie, body: { password, totpCode: totpCode(secret, timeStep(clock)) } });
    expect(res.status).toBe(200);
    const fresh = ((await res.json()) as { codes: string[] }).codes;
    // Old codes no longer work, new ones do.
    expect(await code(await login({ ...dora, recoveryCode: recoveryCodes[2] }))).toBe("invalid_totp");
    expect((await login({ ...dora, recoveryCode: fresh[0] })).status).toBe(204);
    recoveryCodes = fresh;
  });

  it("requires the second factor for password and e-mail changes while enabled", async () => {
    const noCodePw = await api.request("POST", "/auth/password", {
      cookie,
      body: { currentPassword: password, newPassword: "new password while totp" },
    });
    expect([noCodePw.status, await code(noCodePw)]).toEqual([401, "totp_required"]);
    const noCodeEmail = await api.request("POST", "/auth/email", {
      cookie,
      body: { password, email: "dora-other@example.com" },
    });
    expect([noCodeEmail.status, await code(noCodeEmail)]).toEqual([401, "totp_required"]);
  });

  it("is switched off with password and a recovery code", async () => {
    const both = await api.request("POST", "/auth/totp/disable", { cookie, body: { password } });
    expect(await code(both)).toBe("validation_failed");
    const res = await api.request("POST", "/auth/totp/disable", { cookie, body: { password, recoveryCode: recoveryCodes[1] } });
    expect(res.status).toBe(204);
    expect((await login(dora)).status).toBe(204);
    expect(await api.sql("SELECT 1 FROM recovery_code")).toHaveLength(0);
    const [user] = await api.sql<{ totp_secret: string | null }>("SELECT totp_secret FROM app_user WHERE email = 'dora@example.com'");
    expect(user!.totp_secret).toBeNull();
  });
});

describe("changing password and e-mail", () => {
  const emma = { email: "emma@example.com", password };

  it("changes the password with the current one, rotates the current session, and ends all other sessions", async () => {
    const current = sessionCookie(await register({ ...emma, organizationName: "Emma" }));
    const other = sessionCookie(await login(emma));
    const wrong = await api.request("POST", "/auth/password", { cookie: current, body: { currentPassword: "wrong password 123", newPassword: "another long password" } });
    expect([wrong.status, await code(wrong)]).toEqual([401, "invalid_credentials"]);
    const short = await api.request("POST", "/auth/password", { cookie: current, body: { currentPassword: password, newPassword: "short" } });
    expect(await short.json()).toEqual({ code: "validation_failed", fields: ["newPassword"] });

    const ok = await api.request("POST", "/auth/password", { cookie: current, body: { currentPassword: password, newPassword: "another long password" } });
    expect(ok.status).toBe(204);
    const rotated = sessionCookie(ok);
    expect(rotated).not.toBe(current);
    expect((await api.request("GET", "/auth/me", { cookie: current })).status).toBe(401);
    expect((await api.request("GET", "/auth/me", { cookie: rotated })).status).toBe(200);
    expect((await api.request("GET", "/auth/me", { cookie: other })).status).toBe(401);
    expect((await login(emma)).status).toBe(401);
    expect((await login({ ...emma, password: "another long password" })).status).toBe(204);
  });

  it("changes the e-mail with the password, revokes other sessions, and refuses taken e-mails", async () => {
    const cookie = sessionCookie(await login({ ...emma, password: "another long password" }));
    const other = sessionCookie(await login({ ...emma, password: "another long password" }));
    const taken = await api.request("POST", "/auth/email", { cookie, body: { password: "another long password", email: "anna@example.com" } });
    expect([taken.status, await code(taken)]).toEqual([409, "email_taken"]);
    const ok = await api.request("POST", "/auth/email", { cookie, body: { password: "another long password", email: " Emma.New@Example.com " } });
    expect(ok.status).toBe(204);
    const rotated = sessionCookie(ok);
    expect(rotated).not.toBe(cookie);
    expect((await api.request("GET", "/auth/me", { cookie })).status).toBe(401);
    expect((await (await api.request("GET", "/auth/me", { cookie: rotated })).json()).email).toBe("emma.new@example.com");
    expect((await api.request("GET", "/auth/me", { cookie: other })).status).toBe(401);
  });
});

describe("protection", () => {
  it("limits attempts per client address", async () => {
    const limiter = api.app.get(RateLimiter);
    const saved = limiter.limits;
    // Start past every window the earlier tests opened.
    let clock = Date.now() + 3_600_000;
    limiter.now = () => clock;
    limiter.limits = { ...saved, credentials: { max: 3, windowMs: 60_000 } };
    try {
      for (let i = 0; i < 3; i++) expect((await login({ email: "nobody@example.com", password })).status).toBe(401);
      const blocked = await login(anna);
      expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
      // The count lives in the database: a second API process (here: a second limiter) sees it.
      const other = new RateLimiter(api.app.get(PG_POOL));
      other.now = () => clock;
      other.limits = limiter.limits;
      const [window] = await api.sql<{ client: string }>("SELECT client FROM rate_limit_window WHERE bucket = 'credentials'");
      await expect(other.hit("credentials", window!.client)).rejects.toMatchObject({ status: 429 });
      clock += 60_000;
      expect((await login(anna)).status).toBe(204);
    } finally {
      limiter.limits = saved;
      limiter.now = Date.now;
    }
  });

  it("sends security headers and no CORS headers", async () => {
    const res = await api.request("GET", "/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("x-powered-by")).toBeNull();
  });

  it("deletes expired sessions", async () => {
    await api.sql("UPDATE session SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM app_user WHERE email = 'anna@example.com')");
    expect(await api.app.get(IdentityService).deleteExpiredSessions()).toBeGreaterThan(0);
    expect(await api.sql("SELECT 1 FROM session WHERE expires_at <= now()")).toHaveLength(0);
  });
});

describe("oauth quick login", () => {
  const redirectUri = "https://app.unitwerk.example/auth/oauth/google/callback";
  const startAndState = async (options?: { cookie?: string; link?: boolean }) => {
    const res = await api.request("POST", "/auth/oauth/google/start", {
      cookie: options?.cookie,
      body: { redirectUri, locale: "fr", ...(options?.link ? { link: true } : {}) },
    });
    expect(res.status).toBe(200);
    const { authorizationUrl } = (await res.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state");
    expect(state).toBeTruthy();
    return state!;
  };

  it("lists configured providers and validates redirect URIs", async () => {
    const providers = await (await api.request("GET", "/auth/oauth/providers")).json();
    expect(providers).toEqual({ providers: ["google"] });

    for (const badUri of [
      "https://app.unitwerk.example/evil",
      "https://app.unitwerk.example/auth/oauth/google/callback?x=1",
      "ftp://app.unitwerk.example/auth/oauth/google/callback",
    ]) {
      const res = await api.request("POST", "/auth/oauth/google/start", { body: { redirectUri: badUri } });
      expect([res.status, await res.json()], badUri).toEqual([400, { code: "validation_failed", fields: ["redirectUri"] }]);
    }

    const unauthLink = await api.request("POST", "/auth/oauth/google/start", { body: { redirectUri, link: true } });
    expect([unauthLink.status, await code(unauthLink)]).toEqual([401, "unauthenticated"]);
  });

  it("registers a passwordless OAuth user, blocks state replay, unverified email, pre-account takeover, and unlinking the last method", async () => {
    const identity = api.app.get(IdentityService);
    const originalExchange = identity.oauthExchange;
    try {
      const state = await startAndState();
      identity.oauthExchange = async () => ({
        subject: "google-sub-new",
        email: "new.oauth@example.com",
        emailVerified: true,
        name: "OAuth Portfolio",
      });
      const created = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "auth-code-1", state } });
      expect(created.status).toBe(200);
      expect(await created.json()).toEqual({ linked: false });
      const oauthCookie = sessionCookie(created);

      const me = await (await api.request("GET", "/auth/me", { cookie: oauthCookie })).json();
      expect(me).toMatchObject({
        email: "new.oauth@example.com",
        emailVerified: true,
        locale: "fr",
        organizationName: "OAuth Portfolio",
        hasPassword: false,
      });
      expect(me.oauthProviders).toEqual([expect.objectContaining({ provider: "google", email: "new.oauth@example.com" })]);
      expect(await api.sql("SELECT 1 FROM account WHERE tenant_id = $1", [me.organizationId])).toHaveLength(38);

      // Replaying the consumed state fails.
      const replay = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "auth-code-2", state } });
      expect([replay.status, await code(replay)]).toEqual([400, "oauth_state_invalid"]);

      // Unverified email is refused.
      const unverifiedState = await startAndState();
      identity.oauthExchange = async () => ({
        subject: "google-sub-unverified",
        email: "unverified@example.com",
        emailVerified: false,
      });
      const unverified = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "auth-code-3", state: unverifiedState } });
      expect([unverified.status, await code(unverified)]).toEqual([400, "oauth_email_unverified"]);

      // Cannot unlink the last sign-in method when there is no local password.
      const unlinkLast = await api.request("DELETE", "/auth/oauth/google", { cookie: oauthCookie });
      expect([unlinkLast.status, await code(unlinkLast)]).toEqual([409, "oauth_cannot_unlink_last"]);

      // Pre-account takeover guard: matching an existing password account does not auto-link.
      const takeoverState = await startAndState();
      identity.oauthExchange = async () => ({
        subject: "google-sub-anna",
        email: "anna@example.com",
        emailVerified: true,
      });
      const takeover = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "auth-code-4", state: takeoverState } });
      expect([takeover.status, await code(takeover)]).toEqual([409, "oauth_account_exists"]);
    } finally {
      identity.oauthExchange = originalExchange;
    }
  });

  it("links to an authenticated account, blocks duplicate links, enforces TOTP and lockout on OAuth login, and unlinks when a password exists", async () => {
    const identity = api.app.get(IdentityService);
    const originalExchange = identity.oauthExchange;
    try {
      const olgaCookie = sessionCookie(await register({ email: "olga@example.com", password, organizationName: "Olga" }));
      const benCookie = sessionCookie(await login({ email: "ben@example.com", password }));

      identity.oauthExchange = async () => ({
        subject: "google-sub-olga",
        email: "olga.google@example.com",
        emailVerified: true,
      });

      const linkState = await startAndState({ cookie: olgaCookie, link: true });
      const linked = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "link-code", state: linkState } });
      expect([linked.status, await linked.json()]).toEqual([200, { linked: true }]);

      // Another user cannot link the same provider subject.
      const dupState = await startAndState({ cookie: benCookie, link: true });
      const dup = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "dup-code", state: dupState } });
      expect([dup.status, await code(dup)]).toEqual([409, "oauth_already_linked"]);

      // OAuth login works while 2FA is disabled.
      const loginState1 = await startAndState();
      const login1 = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "login-1", state: loginState1 } });
      expect([login1.status, await login1.json()]).toEqual([200, { linked: false }]);
      const olgaOAuthCookie = sessionCookie(login1);

      // Enable TOTP 2FA on Olga -> OAuth login must be rejected with totp_required.
      const setup = await (await api.request("POST", "/auth/totp/setup", { cookie: olgaOAuthCookie, body: { password } })).json();
      const enable = await api.request("POST", "/auth/totp/enable", {
        cookie: olgaOAuthCookie,
        body: { code: totpCode(setup.secret, timeStep(identity.now())) },
      });
      expect(enable.status).toBe(200);

      const loginState2 = await startAndState();
      const blocked2fa = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "login-2", state: loginState2 } });
      expect([blocked2fa.status, await code(blocked2fa)]).toEqual([401, "totp_required"]);

      // Locked account must also be rejected on OAuth login.
      await api.sql("UPDATE app_user SET locked_until = now() + interval '15 minutes' WHERE email = 'olga@example.com'");
      const loginState3 = await startAndState();
      const locked = await api.request("POST", "/auth/oauth/google/callback", { body: { code: "login-3", state: loginState3 } });
      expect([locked.status, await code(locked)]).toEqual([429, "account_locked"]);
      await api.sql("UPDATE app_user SET locked_until = NULL WHERE email = 'olga@example.com'");

      // Unlinking succeeds because Olga has a local password.
      expect((await api.request("DELETE", "/auth/oauth/google", { cookie: olgaOAuthCookie })).status).toBe(204);
      const afterUnlink = await (await api.request("GET", "/auth/me", { cookie: olgaOAuthCookie })).json();
      expect(afterUnlink.oauthProviders).toEqual([]);
    } finally {
      identity.oauthExchange = originalExchange;
    }
  });
});
