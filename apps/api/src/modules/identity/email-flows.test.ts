import type { FakeEmailSender } from "@hv/integrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RateLimiter } from "../../common/rate-limit.js";
import { EMAIL_SENDER } from "../../common/tokens.js";
import { createTestApp, sessionCookie, type TestApp } from "../../test-support.js";

let api: TestApp;
let sender: FakeEmailSender;
const password = "a long enough password";
const savedProvider = process.env.EMAIL_PROVIDER;
const savedOrigin = process.env.PUBLIC_ORIGIN;

function extractToken(text: string): string {
  const match = /[?&]token=([^&\s]+)/.exec(text);
  if (!match) throw new Error(`No token found in email body:\n${text}`);
  return decodeURIComponent(match[1]!);
}

const code = async (res: Response) => ((await res.json()) as { code: string }).code;

beforeAll(async () => {
  process.env.EMAIL_PROVIDER = "fake";
  process.env.PUBLIC_ORIGIN = "https://app.unitwerk.example";
  api = await createTestApp();
  sender = api.app.get<FakeEmailSender>(EMAIL_SENDER);
});

afterAll(async () => {
  if (savedProvider === undefined) delete process.env.EMAIL_PROVIDER;
  else process.env.EMAIL_PROVIDER = savedProvider;
  if (savedOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
  else process.env.PUBLIC_ORIGIN = savedOrigin;
  await api.close();
});

describe("e-mail verification, confirmed e-mail change, password reset and anti-enumeration", () => {
  const email = "eva@example.com";
  let verifyToken: string;

  it("answers new and duplicate registrations identically with 202 and sends separate mails", async () => {
    sender.sent.length = 0;

    const first = await api.request("POST", "/auth/register", {
      body: { email, password, organizationName: "Eva Estates", locale: "de" },
    });
    expect(first.status).toBe(202);
    expect(first.headers.get("set-cookie")).toBeNull();
    expect(await first.json()).toEqual({ verificationSent: true });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.to).toBe(email);
    expect(sender.sent[0]!.text).toContain("https://app.unitwerk.example/verify-email?token=");
    verifyToken = extractToken(sender.sent[0]!.text);

    const duplicate = await api.request("POST", "/auth/register", {
      body: { email: "EVA@example.com", password: "another long password", organizationName: "Other" },
    });
    expect(duplicate.status).toBe(202);
    expect(duplicate.headers.get("set-cookie")).toBeNull();
    expect(await duplicate.json()).toEqual({ verificationSent: true });
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]!.to).toBe(email);
    expect(sender.sent[1]!.text).toContain("https://app.unitwerk.example/forgot-password");
  });

  it("blocks login until verified, then verifies once and rejects replay", async () => {
    // Wrong password still answers invalid_credentials (never reveals verification status).
    const wrong = await api.request("POST", "/auth/login", { body: { email, password: "wrong password 123" } });
    expect([wrong.status, await code(wrong)]).toEqual([401, "invalid_credentials"]);

    const unverified = await api.request("POST", "/auth/login", { body: { email, password } });
    expect([unverified.status, await code(unverified)]).toEqual([403, "email_unverified"]);

    const verify = await api.request("POST", "/auth/email/verify", { body: { token: verifyToken } });
    expect([verify.status, await verify.json()]).toEqual([200, { status: "verified" }]);

    const replay = await api.request("POST", "/auth/email/verify", { body: { token: verifyToken } });
    expect([replay.status, await code(replay)]).toEqual([400, "email_token_invalid"]);

    const loggedIn = await api.request("POST", "/auth/login", { body: { email, password } });
    expect(loggedIn.status).toBe(204);
    const cookie = sessionCookie(loggedIn);
    const me = await (await api.request("GET", "/auth/me", { cookie })).json();
    expect(me.emailVerified).toBe(true);
  });

  it("requires e-mail confirmation before swapping login e-mail and revokes sessions once confirmed", async () => {
    const cookie = sessionCookie(await api.request("POST", "/auth/login", { body: { email, password } }));
    sender.sent.length = 0;

    const change = await api.request("POST", "/auth/email", {
      cookie,
      body: { password, email: "eva.new@example.com" },
    });
    expect(change.status).toBe(200);
    expect(change.headers.get("set-cookie")).toBeNull();
    expect(await change.json()).toEqual({ pendingConfirmation: true });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.to).toBe("eva.new@example.com");

    // Old email is still active until confirmed.
    expect((await (await api.request("GET", "/auth/me", { cookie })).json()).email).toBe(email);

    const changeToken = extractToken(sender.sent[0]!.text);
    const confirmed = await api.request("POST", "/auth/email/verify", { body: { token: changeToken } });
    expect([confirmed.status, await confirmed.json()]).toEqual([200, { status: "changed" }]);

    // Existing sessions were revoked and new email is active.
    expect((await api.request("GET", "/auth/me", { cookie })).status).toBe(401);
    const relogin = await api.request("POST", "/auth/login", { body: { email: "eva.new@example.com", password } });
    expect(relogin.status).toBe(204);
  });

  it("resets password silently, clears lock, cancels pending change_email tokens, revokes sessions and rejects replay", async () => {
    const newEmail = "eva.new@example.com";
    const cookie = sessionCookie(await api.request("POST", "/auth/login", { body: { email: newEmail, password } }));
    sender.sent.length = 0;

    // Create a pending change_email token that reset must invalidate.
    await api.request("POST", "/auth/email", { cookie, body: { password, email: "eva.aborted@example.com" } });
    const pendingChangeToken = extractToken(sender.sent[0]!.text);

    // Lock the account.
    await api.sql("UPDATE app_user SET locked_until = now() + interval '15 minutes' WHERE email = $1", [newEmail]);

    sender.sent.length = 0;
    const unknownReset = await api.request("POST", "/auth/password-reset/request", { body: { email: "nobody@example.com" } });
    expect(unknownReset.status).toBe(204);
    expect(sender.sent).toHaveLength(0);

    const knownReset = await api.request("POST", "/auth/password-reset/request", { body: { email: newEmail } });
    expect(knownReset.status).toBe(204);
    expect(sender.sent).toHaveLength(1);
    const resetToken = extractToken(sender.sent[0]!.text);

    const nextPassword = "a brand new password 456";
    const done = await api.request("POST", "/auth/password-reset/confirm", { body: { token: resetToken, newPassword: nextPassword } });
    expect(done.status).toBe(204);

    // Token cannot be replayed, old session is gone, pending change_email token is gone.
    expect([
      (await api.request("POST", "/auth/password-reset/confirm", { body: { token: resetToken, newPassword: nextPassword } })).status,
    ]).toEqual([400]);
    expect((await api.request("GET", "/auth/me", { cookie })).status).toBe(401);
    const staleChange = await api.request("POST", "/auth/email/verify", { body: { token: pendingChangeToken } });
    expect([staleChange.status, await code(staleChange)]).toEqual([400, "email_token_invalid"]);

    // Lock is cleared and new password works.
    expect((await api.request("POST", "/auth/login", { body: { email: newEmail, password: nextPassword } })).status).toBe(204);
  });

  it("rate-limits outgoing auth e-mails with the stricter email bucket", async () => {
    const limiter = api.app.get(RateLimiter);
    const saved = limiter.limits;
    const clock = Date.now() + 7_200_000;
    limiter.now = () => clock;
    limiter.limits = { ...saved, email: { max: 2, windowMs: 15 * 60_000 } };
    try {
      expect((await api.request("POST", "/auth/password-reset/request", { body: { email: "nobody@example.com" } })).status).toBe(204);
      expect((await api.request("POST", "/auth/password-reset/request", { body: { email: "nobody@example.com" } })).status).toBe(204);
      const blocked = await api.request("POST", "/auth/password-reset/request", { body: { email: "nobody@example.com" } });
      expect([blocked.status, await code(blocked)]).toEqual([429, "rate_limited"]);
    } finally {
      limiter.limits = saved;
      limiter.now = Date.now;
    }
  });
});
