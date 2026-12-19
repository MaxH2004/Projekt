import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import type {
  ErrorCode,
  Locale,
  LoginRequest,
  MeResponse,
  OAuthCallbackRequest,
  OAuthProvider,
  OAuthStartRequest,
  OAuthStartResponse,
  RecoveryCodesResponse,
  RegisterRequest,
  TotpSetupResponse,
} from "@hv/contracts";
import { enterTenant, seedChartOfAccounts, SKR04_RENTAL_2026, withIdentity } from "@hv/db";
import type { EmailSender } from "@hv/integrations";
import type pg from "pg";
import { ApiError } from "../../common/api-error.js";
import { APP_CONFIG, type AppConfig } from "../../common/config.js";
import { EMAIL_SENDER, PG_POOL } from "../../common/tokens.js";
import { emailChangeEmail, existingAccountEmail, passwordResetEmail, verificationEmail } from "./auth-emails.js";
import {
  buildAuthorizationUrl,
  configuredOAuthProviders,
  exchangeOAuthCode,
  generatePkce,
  validateOAuthRedirectUri,
  type OAuthExchangeFn,
} from "./oauth.js";
import { DUMMY_HASH, hashPassword, verifyPassword } from "./password.js";
import { SecretBox } from "./secret-box.js";
import { base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from "./totp.js";

/** Who is making the request. Set by SessionGuard. */
export interface AuthContext {
  readonly userId: string;
  readonly tenantId: string;
}

export interface NewSession {
  readonly token: string;
  readonly maxAgeSeconds: number;
}

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();
const RECOVERY_CODE_COUNT = 10;

/** 60 random bits as twelve base32 characters, printed as XXXX-XXXX-XXXX. */
function newRecoveryCode(): string {
  return base32Encode(randomBytes(8)).slice(0, 12);
}
export const formatRecoveryCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}`;

/** The second factor a user gives: a code from the app or a recovery code. */
export type SecondFactor = { totpCode?: string; recoveryCode?: string };

@Injectable()
export class IdentityService {
  private readonly box: SecretBox;
  /** Replaceable in tests. */
  now: () => number = Date.now;
  /** Replaceable in tests to avoid external network calls during OAuth callbacks. */
  oauthExchange: OAuthExchangeFn;

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(EMAIL_SENDER) private readonly emailSender: EmailSender | null = null,
  ) {
    this.box = new SecretBox(config.authSecretKey);
    this.oauthExchange = (input) => exchangeOAuthCode(this.config.oauth, input);
  }

  /** Public base URL used inside verification and password-reset e-mail links. */
  private appOrigin(fallbackOrigin?: string): string {
    return this.config.publicOrigin ?? fallbackOrigin ?? "http://127.0.0.1:3000";
  }

  /** Creates a single-use token (only SHA-256 hash stored) and returns the raw token for e-mail links. */
  private async issueEmailToken(
    c: pg.PoolClient,
    userId: string,
    purpose: "verify_email" | "change_email" | "reset_password",
    ttlMinutes: number,
    targetEmail?: string,
  ): Promise<string> {
    const raw = randomBytes(32).toString("base64url");
    await c.query("DELETE FROM email_token WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);
    await c.query(
      `INSERT INTO email_token (user_id, purpose, target_email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [userId, purpose, targetEmail ?? null, hashToken(raw), ttlMinutes],
    );
    return raw;
  }

  /**
   * Creates the organization with its first user and chart of accounts.
   * When outgoing e-mail is configured, both new and duplicate registrations return
   * `null` (HTTP 202) and send an e-mail (verification link vs. existing-account notice),
   * preventing e-mail enumeration; users must verify before logging in.
   * Without outgoing e-mail, new registrations immediately return a session and
   * duplicates throw `email_taken`.
   */
  async register(input: RegisterRequest, fallbackOrigin?: string): Promise<NewSession | null> {
    const passwordHash = await hashPassword(input.password);
    const tenantId = randomUUID();
    const locale: Locale = input.locale ?? "de";
    try {
      const { session, verifyToken } = await withIdentity(this.pool, async (c) => {
        await c.query("INSERT INTO organization (id, name) VALUES ($1, $2)", [tenantId, input.organizationName]);
        const userId = (
          await c.query<{ id: string }>("INSERT INTO app_user (email, password_hash, locale) VALUES ($1, $2, $3) RETURNING id", [
            input.email,
            passwordHash,
            locale,
          ])
        ).rows[0]!.id;
        await c.query("INSERT INTO membership (user_id, tenant_id) VALUES ($1, $2)", [userId, tenantId]);
        const session = this.emailSender ? null : await this.createSession(c, userId, tenantId);
        const verifyToken = this.emailSender ? await this.issueEmailToken(c, userId, "verify_email", 60 * 24, input.email) : null;
        // From here on the transaction acts inside the new tenant.
        await enterTenant(c, tenantId);
        await seedChartOfAccounts(c, tenantId, SKR04_RENTAL_2026);
        return { session, verifyToken };
      });
      if (this.emailSender && verifyToken) {
        const url = `${this.appOrigin(fallbackOrigin)}/verify-email?token=${encodeURIComponent(verifyToken)}`;
        await this.emailSender.send(verificationEmail(input.email, locale, url));
      }
      return session;
    } catch (err) {
      if (isUniqueViolation(err, "app_user_email_key")) {
        if (this.emailSender) {
          const origin = this.appOrigin(fallbackOrigin);
          await this.emailSender.send(existingAccountEmail(input.email, locale, `${origin}/login`, `${origin}/forgot-password`));
          return null;
        }
        throw new ApiError("email_taken");
      }
      throw err;
    }
  }

  async login(input: LoginRequest): Promise<NewSession> {
    // Run CPU-heavy scrypt outside any DB transaction/lock so concurrent logins cannot exhaust the pool.
    const lookup = (
      await withIdentity(this.pool, (c) =>
        c.query<{ id: string; password_hash: string | null; locked: boolean }>(
          `SELECT id, password_hash, coalesce(locked_until > now(), false) AS locked FROM app_user WHERE email = $1`,
          [input.email],
        ),
      )
    ).rows[0];
    if (!lookup || !lookup.password_hash) {
      await verifyPassword(input.password, await DUMMY_HASH);
      throw new ApiError("invalid_credentials");
    }
    if (lookup.locked) throw new ApiError("account_locked");
    const passwordMatches = await verifyPassword(input.password, lookup.password_hash);

    // Failures are returned, not thrown, so the failed-login counter commits.
    const outcome = await withIdentity(this.pool, async (c): Promise<NewSession | ErrorCode> => {
      const user = (
        await c.query<{
          id: string;
          password_hash: string | null;
          email_verified_at: Date | null;
          totp_secret: string | null;
          totp_enabled_at: Date | null;
          totp_last_step: string | null;
          locked: boolean;
        }>(
          `SELECT id, password_hash, email_verified_at, totp_secret, totp_enabled_at, totp_last_step,
                  coalesce(locked_until > now(), false) AS locked
           FROM app_user WHERE id = $1 FOR UPDATE`,
          [lookup.id],
        )
      ).rows[0];

      if (!user || !user.password_hash) return "invalid_credentials";
      if (user.locked) return "account_locked";
      const validPassword =
        user.password_hash === lookup.password_hash ? passwordMatches : await verifyPassword(input.password, user.password_hash);
      if (!validPassword) {
        await this.recordFailure(c, user.id);
        return "invalid_credentials";
      }

      if (this.emailSender && !user.email_verified_at) return "email_unverified";

      if (user.totp_enabled_at && user.totp_secret) {
        if (!input.totpCode && !input.recoveryCode) return "totp_required";
        if (!(await this.checkSecondFactor(c, user, input))) {
          await this.recordFailure(c, user.id);
          return "invalid_totp";
        }
      }

      await c.query("UPDATE app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1", [user.id]);
      await c.query("DELETE FROM session WHERE user_id = $1 AND expires_at <= now()", [user.id]);
      const membership = (
        await c.query<{ tenant_id: string }>("SELECT tenant_id FROM membership WHERE user_id = $1 ORDER BY created_at LIMIT 1", [user.id])
      ).rows[0];
      if (!membership) return "invalid_credentials";
      return this.createSession(c, user.id, membership.tenant_id);
    });
    if (typeof outcome === "string") throw new ApiError(outcome);
    return outcome;
  }

  async resolveSession(token: string): Promise<AuthContext | null> {
    const row = (
      await withIdentity(this.pool, (c) =>
        c.query<{ user_id: string; tenant_id: string }>("SELECT user_id, tenant_id FROM session WHERE token_hash = $1 AND expires_at > now()", [
          hashToken(token),
        ]),
      )
    ).rows[0];
    return row ? { userId: row.user_id, tenantId: row.tenant_id } : null;
  }

  async logout(token: string): Promise<void> {
    await withIdentity(this.pool, (c) => c.query("DELETE FROM session WHERE token_hash = $1", [hashToken(token)]));
  }

  async me(auth: AuthContext): Promise<MeResponse> {
    const data = await withIdentity(this.pool, async (c) => {
      const row = (
        await c.query<{
          email: string;
          email_verified: boolean;
          locale: MeResponse["locale"];
          totp_enabled: boolean;
          has_password: boolean;
          name: string;
        }>(
          `SELECT u.email, u.email_verified_at IS NOT NULL AS email_verified, u.locale,
                  u.totp_enabled_at IS NOT NULL AS totp_enabled, u.password_hash IS NOT NULL AS has_password, o.name
           FROM app_user u, organization o WHERE u.id = $1 AND o.id = $2`,
          [auth.userId, auth.tenantId],
        )
      ).rows[0];
      if (!row) return null;
      const oauthRows = (
        await c.query<{ provider: OAuthProvider; provider_email: string | null; created_at: Date }>(
          "SELECT provider, provider_email, created_at FROM oauth_identity WHERE user_id = $1 ORDER BY created_at",
          [auth.userId],
        )
      ).rows;
      return { row, oauthRows };
    });
    if (!data) throw new ApiError("unauthenticated");
    return {
      userId: auth.userId,
      email: data.row.email,
      emailVerified: data.row.email_verified,
      locale: data.row.locale,
      organizationId: auth.tenantId,
      organizationName: data.row.name,
      totpEnabled: data.row.totp_enabled,
      hasPassword: data.row.has_password,
      oauthProviders: data.oauthRows.map((o) => ({
        provider: o.provider,
        email: o.provider_email,
        linkedAt: o.created_at.toISOString(),
      })),
    };
  }

  /** Lists OAuth quick-login providers configured in this environment. */
  configuredOAuthProviders(): OAuthProvider[] {
    return configuredOAuthProviders(this.config.oauth);
  }

  /** Starts an OAuth 2.0 / OIDC login, registration, or account-linking flow with PKCE and state/nonce. */
  async startOAuth(provider: OAuthProvider, input: OAuthStartRequest, linkUserId?: string): Promise<OAuthStartResponse> {
    validateOAuthRedirectUri(provider, input.redirectUri, this.config.publicOrigin);
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const pkce = generatePkce();
    const authorizationUrl = buildAuthorizationUrl(provider, this.config.oauth, {
      state,
      nonce,
      codeChallenge: pkce.challenge,
      redirectUri: input.redirectUri,
    });
    await withIdentity(this.pool, async (c) => {
      await c.query("DELETE FROM oauth_state WHERE expires_at <= now()");
      await c.query(
        `INSERT INTO oauth_state (state_hash, provider, code_verifier, nonce, redirect_uri, locale, link_user_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '10 minutes')`,
        [hashToken(state), provider, pkce.verifier, nonce, input.redirectUri, input.locale ?? "de", linkUserId ?? null],
      );
    });
    return { authorizationUrl };
  }

  /** Completes an OAuth callback: verifies state & OIDC ID token, then signs in, registers, or links. */
  async completeOAuth(provider: OAuthProvider, input: OAuthCallbackRequest): Promise<{ readonly linked: boolean; readonly session?: NewSession }> {
    const stored = await withIdentity(
      this.pool,
      async (c) =>
        (
          await c.query<{ code_verifier: string; nonce: string; redirect_uri: string; locale: string; link_user_id: string | null }>(
            `DELETE FROM oauth_state
             WHERE state_hash = $1 AND provider = $2 AND expires_at > now()
             RETURNING code_verifier, nonce, redirect_uri, locale, link_user_id`,
            [hashToken(input.state), provider],
          )
        ).rows[0],
    );
    if (!stored) throw new ApiError("oauth_state_invalid");

    const profile = await this.oauthExchange({
      provider,
      code: input.code,
      codeVerifier: stored.code_verifier,
      redirectUri: stored.redirect_uri,
      expectedNonce: stored.nonce,
    });
    if (!profile.emailVerified) throw new ApiError("oauth_email_unverified");

    // Account-linking flow initiated from /account by an already signed-in user.
    if (stored.link_user_id) {
      const linkUserId = stored.link_user_id;
      try {
        await withIdentity(this.pool, async (c) => {
          const existing = (
            await c.query<{ user_id: string }>("SELECT user_id FROM oauth_identity WHERE provider = $1 AND provider_subject = $2", [
              provider,
              profile.subject,
            ])
          ).rows[0];
          if (existing) {
            if (existing.user_id !== linkUserId) throw new ApiError("oauth_already_linked");
            return;
          }
          await c.query(
            `INSERT INTO oauth_identity (user_id, provider, provider_subject, provider_email)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, provider) DO UPDATE SET provider_subject = EXCLUDED.provider_subject, provider_email = EXCLUDED.provider_email`,
            [linkUserId, provider, profile.subject, profile.email],
          );
        });
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (isUniqueViolation(err, "oauth_identity_provider_provider_subject_key")) throw new ApiError("oauth_already_linked");
        throw err;
      }
      return { linked: true };
    }

    // Login or first-time registration via OAuth.
    const session = await withIdentity(this.pool, async (c): Promise<NewSession> => {
      const existingIdentity = (
        await c.query<{ user_id: string }>("SELECT user_id FROM oauth_identity WHERE provider = $1 AND provider_subject = $2", [
          provider,
          profile.subject,
        ])
      ).rows[0];

      if (existingIdentity) {
        const user = (
          await c.query<{ id: string; locked: boolean; totp_enabled: boolean }>(
            "SELECT id, coalesce(locked_until > now(), false) AS locked, totp_enabled_at IS NOT NULL AS totp_enabled FROM app_user WHERE id = $1 FOR UPDATE",
            [existingIdentity.user_id],
          )
        ).rows[0];
        if (!user) throw new ApiError("invalid_credentials");
        if (user.locked) throw new ApiError("account_locked");
        if (user.totp_enabled) throw new ApiError("totp_required");
        await c.query("UPDATE app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1", [user.id]);
        await c.query("DELETE FROM session WHERE user_id = $1 AND expires_at <= now()", [user.id]);
        const membership = (
          await c.query<{ tenant_id: string }>("SELECT tenant_id FROM membership WHERE user_id = $1 ORDER BY created_at LIMIT 1", [user.id])
        ).rows[0];
        if (!membership) throw new ApiError("invalid_credentials");
        return this.createSession(c, user.id, membership.tenant_id);
      }

      // Do not auto-link to an existing unverified email/password account (prevents pre-account takeover).
      const existingEmail = (await c.query<{ id: string }>("SELECT id FROM app_user WHERE email = $1", [profile.email])).rows[0];
      if (existingEmail) throw new ApiError("oauth_account_exists");

      const tenantId = randomUUID();
      const orgName = (profile.name ?? profile.email.split("@")[0] ?? "Portfolio").slice(0, 200);
      await c.query("INSERT INTO organization (id, name) VALUES ($1, $2)", [tenantId, orgName]);
      let userId: string;
      try {
        userId = (
          await c.query<{ id: string }>(
            "INSERT INTO app_user (email, password_hash, locale, email_verified_at) VALUES ($1, NULL, $2, now()) RETURNING id",
            [profile.email, stored.locale],
          )
        ).rows[0]!.id;
      } catch (err) {
        if (isUniqueViolation(err, "app_user_email_key")) throw new ApiError("oauth_account_exists");
        throw err;
      }
      await c.query("INSERT INTO membership (user_id, tenant_id) VALUES ($1, $2)", [userId, tenantId]);
      await c.query("INSERT INTO oauth_identity (user_id, provider, provider_subject, provider_email) VALUES ($1, $2, $3, $4)", [
        userId,
        provider,
        profile.subject,
        profile.email,
      ]);
      const newSession = await this.createSession(c, userId, tenantId);
      await enterTenant(c, tenantId);
      await seedChartOfAccounts(c, tenantId, SKR04_RENTAL_2026);
      return newSession;
    });
    return { linked: false, session };
  }

  /** Unlinks an OAuth provider unless it is the user's last sign-in method. */
  async unlinkOAuth(auth: AuthContext, provider: OAuthProvider): Promise<void> {
    await withIdentity(this.pool, async (c) => {
      const user = (
        await c.query<{ has_password: boolean }>("SELECT password_hash IS NOT NULL AS has_password FROM app_user WHERE id = $1 FOR UPDATE", [
          auth.userId,
        ])
      ).rows[0];
      if (!user) throw new ApiError("unauthenticated");
      const count = (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM oauth_identity WHERE user_id = $1", [auth.userId])).rows[0]!.n;
      if (!user.has_password && count <= 1) throw new ApiError("oauth_cannot_unlink_last");
      const deleted = await c.query("DELETE FROM oauth_identity WHERE user_id = $1 AND provider = $2", [auth.userId, provider]);
      if (deleted.rowCount === 0) throw new ApiError("not_found");
    });
  }

  /** Stores a new TOTP secret after confirming the password. It only takes effect once confirmed by `enableTotp`. */
  async setupTotp(auth: AuthContext, password: string): Promise<TotpSetupResponse> {
    const secret = generateTotpSecret();
    const email = await this.confirmed(auth, password, {}, "never", async (c) => {
      const user = (await c.query<{ email: string; enabled: boolean }>("SELECT email, totp_enabled_at IS NOT NULL AS enabled FROM app_user WHERE id = $1", [auth.userId])).rows[0]!;
      if (user.enabled) return null;
      await c.query("UPDATE app_user SET totp_secret = $2 WHERE id = $1", [auth.userId, this.box.seal(secret, auth.userId)]);
      return user.email;
    });
    if (email === null) throw new ApiError("totp_already_enabled");
    return { secret, uri: otpauthUri(secret, email, this.config.totpIssuer) };
  }

  /** Turns two-factor authentication on, revokes other active sessions, and returns the recovery codes, shown once. */
  async enableTotp(auth: AuthContext, currentToken: string, code: string): Promise<RecoveryCodesResponse> {
    const result = await withIdentity(this.pool, async (c): Promise<ErrorCode | RecoveryCodesResponse> => {
      const user = (
        await c.query<{ totp_secret: string | null; enabled: boolean; locked: boolean }>(
          "SELECT totp_secret, totp_enabled_at IS NOT NULL AS enabled, coalesce(locked_until > now(), false) AS locked FROM app_user WHERE id = $1 FOR UPDATE",
          [auth.userId],
        )
      ).rows[0];
      if (!user) return "unauthenticated";
      if (user.locked) return "account_locked";
      if (user.enabled) return "totp_already_enabled";
      if (!user.totp_secret) return "totp_not_set_up";
      const step = verifyTotp(this.box.open(user.totp_secret, auth.userId), code, this.now(), null);
      if (step === null) {
        await this.recordFailure(c, auth.userId);
        return "invalid_totp";
      }
      await c.query("UPDATE app_user SET totp_enabled_at = now(), totp_last_step = $2, failed_logins = 0, locked_until = NULL WHERE id = $1", [
        auth.userId,
        step,
      ]);
      await c.query("DELETE FROM session WHERE user_id = $1 AND token_hash <> $2", [auth.userId, hashToken(currentToken)]);
      return { codes: await this.replaceRecoveryCodes(c, auth.userId) };
    });
    if (typeof result === "string") throw new ApiError(result);
    return result;
  }

  /** New recovery codes; the old ones stop working and other sessions are revoked. Needs the password and a second factor. */
  async regenerateRecoveryCodes(auth: AuthContext, currentToken: string, password: string, factor: SecondFactor): Promise<RecoveryCodesResponse> {
    return this.confirmed(auth, password, factor, "always", async (c) => {
      await c.query("DELETE FROM session WHERE user_id = $1 AND token_hash <> $2", [auth.userId, hashToken(currentToken)]);
      return { codes: await this.replaceRecoveryCodes(c, auth.userId) };
    });
  }

  /** Turns two-factor authentication off and revokes other active sessions. Needs the password and a second factor. */
  async disableTotp(auth: AuthContext, currentToken: string, password: string, factor: SecondFactor): Promise<void> {
    await this.confirmed(auth, password, factor, "always", async (c) => {
      await c.query("UPDATE app_user SET totp_enabled_at = NULL, totp_secret = NULL, totp_last_step = NULL WHERE id = $1", [auth.userId]);
      await c.query("DELETE FROM recovery_code WHERE user_id = $1", [auth.userId]);
      await c.query("DELETE FROM session WHERE user_id = $1 AND token_hash <> $2", [auth.userId, hashToken(currentToken)]);
    });
  }

  /** Sets a new password (or initial password for OAuth-only users), revokes every existing session, and returns a rotated session. */
  async changePassword(auth: AuthContext, currentPassword: string | undefined, newPassword: string, factor: SecondFactor = {}): Promise<NewSession> {
    const hash = await hashPassword(newPassword);
    const hasPassword = (
      await withIdentity(this.pool, (c) =>
        c.query<{ has_password: boolean }>("SELECT password_hash IS NOT NULL AS has_password FROM app_user WHERE id = $1", [auth.userId]),
      )
    ).rows[0]?.has_password;
    if (hasPassword === undefined) throw new ApiError("unauthenticated");
    if (!hasPassword) {
      return withIdentity(this.pool, async (c) => {
        const user = (
          await c.query<{ has_password: boolean }>("SELECT password_hash IS NOT NULL AS has_password FROM app_user WHERE id = $1 FOR UPDATE", [
            auth.userId,
          ])
        ).rows[0];
        if (!user) throw new ApiError("unauthenticated");
        if (user.has_password) throw new ApiError("invalid_credentials");
        await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [auth.userId, hash]);
        await c.query("DELETE FROM session WHERE user_id = $1", [auth.userId]);
        return this.createSession(c, auth.userId, auth.tenantId);
      });
    }
    if (!currentPassword) throw new ApiError("validation_failed", ["currentPassword"]);
    return this.confirmed(auth, currentPassword, factor, "if_enabled", async (c) => {
      await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [auth.userId, hash]);
      await c.query("DELETE FROM session WHERE user_id = $1", [auth.userId]);
      return this.createSession(c, auth.userId, auth.tenantId);
    });
  }

  /**
   * Changes the login e-mail. When outgoing e-mail is configured, sends a confirmation link
   * to the new address before swapping (returns `null`). Without outgoing e-mail, swaps
   * immediately and returns a rotated session.
   */
  async changeEmail(
    auth: AuthContext,
    password: string,
    email: string,
    factor: SecondFactor = {},
    fallbackOrigin?: string,
  ): Promise<NewSession | null> {
    if (this.emailSender) {
      const result = await this.confirmed(auth, password, factor, "if_enabled", async (c) => {
        const user = (await c.query<{ locale: Locale }>("SELECT locale FROM app_user WHERE id = $1", [auth.userId])).rows[0]!;
        const exists = (await c.query<{ id: string }>("SELECT id FROM app_user WHERE email = $1", [email])).rows[0];
        if (exists) throw new ApiError("email_taken");
        const token = await this.issueEmailToken(c, auth.userId, "change_email", 60 * 24, email);
        return { locale: user.locale, token };
      });
      const url = `${this.appOrigin(fallbackOrigin)}/verify-email?token=${encodeURIComponent(result.token)}`;
      await this.emailSender.send(emailChangeEmail(email, result.locale, url));
      return null;
    }
    try {
      return await this.confirmed(auth, password, factor, "if_enabled", async (c) => {
        await c.query("UPDATE app_user SET email = $2 WHERE id = $1", [auth.userId, email]);
        await c.query("DELETE FROM session WHERE user_id = $1", [auth.userId]);
        return this.createSession(c, auth.userId, auth.tenantId);
      });
    } catch (err) {
      if (isUniqueViolation(err, "app_user_email_key")) throw new ApiError("email_taken");
      throw err;
    }
  }

  /** Re-sends the verification e-mail if the current account e-mail is not verified yet. */
  async resendVerification(auth: AuthContext, fallbackOrigin?: string): Promise<void> {
    if (!this.emailSender) return;
    const issued = await withIdentity(this.pool, async (c) => {
      const user = (
        await c.query<{ email: string; locale: Locale; verified: boolean }>(
          "SELECT email, locale, email_verified_at IS NOT NULL AS verified FROM app_user WHERE id = $1",
          [auth.userId],
        )
      ).rows[0];
      if (!user || user.verified) return null;
      const token = await this.issueEmailToken(c, auth.userId, "verify_email", 60 * 24, user.email);
      return { email: user.email, locale: user.locale, token };
    });
    if (!issued) return;
    const url = `${this.appOrigin(fallbackOrigin)}/verify-email?token=${encodeURIComponent(issued.token)}`;
    await this.emailSender.send(verificationEmail(issued.email, issued.locale, url));
  }

  /** Confirms either an initial e-mail verification or a pending e-mail address change. */
  async verifyEmailToken(rawToken: string): Promise<"verified" | "changed"> {
    try {
      return await withIdentity(this.pool, async (c) => {
        const row = (
          await c.query<{ id: string; user_id: string; purpose: string; target_email: string | null }>(
            `UPDATE email_token
             SET used_at = now()
             WHERE token_hash = $1
               AND purpose IN ('verify_email', 'change_email')
               AND used_at IS NULL
               AND expires_at > now()
             RETURNING id, user_id, purpose, target_email`,
            [hashToken(rawToken)],
          )
        ).rows[0];
        if (!row) throw new ApiError("email_token_invalid");
        if (row.purpose === "change_email") {
          if (!row.target_email) throw new ApiError("email_token_invalid");
          await c.query("UPDATE app_user SET email = $2, email_verified_at = now() WHERE id = $1", [row.user_id, row.target_email]);
          await c.query("DELETE FROM session WHERE user_id = $1", [row.user_id]);
          return "changed";
        }
        await c.query("UPDATE app_user SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1", [row.user_id]);
        return "verified";
      });
    } catch (err) {
      if (isUniqueViolation(err, "app_user_email_key")) throw new ApiError("email_taken");
      throw err;
    }
  }

  /** Sends a password reset link if the account exists. Always succeeds silently (no enumeration). */
  async requestPasswordReset(email: string, fallbackOrigin?: string): Promise<void> {
    if (!this.emailSender) return;
    const issued = await withIdentity(this.pool, async (c) => {
      const user = (await c.query<{ id: string; locale: Locale }>("SELECT id, locale FROM app_user WHERE email = $1", [email])).rows[0];
      if (!user) return null;
      const token = await this.issueEmailToken(c, user.id, "reset_password", 60);
      return { locale: user.locale, token };
    });
    if (!issued) return;
    const url = `${this.appOrigin(fallbackOrigin)}/reset-password?token=${encodeURIComponent(issued.token)}`;
    await this.emailSender.send(passwordResetEmail(email, issued.locale, url));
  }

  /** Sets a new password using a valid one-time reset token and revokes every active session. */
  async confirmPasswordReset(rawToken: string, newPassword: string): Promise<void> {
    const hash = await hashPassword(newPassword);
    await withIdentity(this.pool, async (c) => {
      const row = (
        await c.query<{ user_id: string }>(
          `UPDATE email_token
           SET used_at = now()
           WHERE token_hash = $1
             AND purpose = 'reset_password'
             AND used_at IS NULL
             AND expires_at > now()
           RETURNING user_id`,
          [hashToken(rawToken)],
        )
      ).rows[0];
      if (!row) throw new ApiError("email_token_invalid");
      await c.query(
        "UPDATE app_user SET password_hash = $2, email_verified_at = coalesce(email_verified_at, now()), failed_logins = 0, locked_until = NULL WHERE id = $1",
        [row.user_id, hash],
      );
      await c.query("DELETE FROM email_token WHERE user_id = $1 AND purpose = 'change_email' AND used_at IS NULL", [row.user_id]);
      await c.query("DELETE FROM session WHERE user_id = $1", [row.user_id]);
    });
  }

  /** The language for the interface and, later, for documents and e-mails. */
  async setLocale(auth: AuthContext, locale: MeResponse["locale"]): Promise<void> {
    await withIdentity(this.pool, (c) => c.query("UPDATE app_user SET locale = $2 WHERE id = $1", [auth.userId, locale]));
  }

  /** Deletes sessions, OAuth states and email tokens that have expired. Returns how many sessions were deleted. */
  async deleteExpiredSessions(): Promise<number> {
    return withIdentity(this.pool, async (c) => {
      await c.query("DELETE FROM oauth_state WHERE expires_at <= now()");
      await c.query("DELETE FROM email_token WHERE expires_at <= now() OR used_at < now() - interval '1 day'");
      return (await c.query("DELETE FROM session WHERE expires_at <= now()")).rowCount ?? 0;
    });
  }

  /**
   * Runs `fn` after checking the password and, if `needsSecondFactor` and
   * two-factor authentication is on, a code. Wrong answers count as failed
   * logins, so these checks cannot be used to guess the password.
   */
  private async confirmed<T>(
    auth: AuthContext,
    password: string,
    factor: SecondFactor,
    secondFactorMode: "never" | "if_enabled" | "always",
    fn: (c: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    const pre = (
      await withIdentity(this.pool, (c) =>
        c.query<{ password_hash: string | null; locked: boolean }>(
          "SELECT password_hash, coalesce(locked_until > now(), false) AS locked FROM app_user WHERE id = $1",
          [auth.userId],
        ),
      )
    ).rows[0];
    if (!pre) throw new ApiError("unauthenticated");
    if (pre.locked) throw new ApiError("account_locked");
    if (!pre.password_hash) {
      await verifyPassword(password, await DUMMY_HASH);
      throw new ApiError("invalid_credentials");
    }
    const passwordMatches = await verifyPassword(password, pre.password_hash);

    const outcome = await withIdentity(this.pool, async (c): Promise<{ ok: T } | ErrorCode> => {
      const user = (
        await c.query<{ id: string; password_hash: string | null; totp_secret: string | null; totp_enabled_at: Date | null; totp_last_step: string | null; locked: boolean }>(
          `SELECT id, password_hash, totp_secret, totp_enabled_at, totp_last_step, coalesce(locked_until > now(), false) AS locked
           FROM app_user WHERE id = $1 FOR UPDATE`,
          [auth.userId],
        )
      ).rows[0];
      if (!user) return "unauthenticated";
      if (user.locked) return "account_locked";
      if (!user.password_hash) return "invalid_credentials";
      const validPassword =
        user.password_hash === pre.password_hash ? passwordMatches : await verifyPassword(password, user.password_hash);
      if (!validPassword) {
        await this.recordFailure(c, user.id);
        return "invalid_credentials";
      }
      if (secondFactorMode === "always" || (secondFactorMode === "if_enabled" && user.totp_enabled_at)) {
        if (!user.totp_enabled_at) return "totp_not_set_up";
        if (!factor.totpCode && !factor.recoveryCode) return "totp_required";
        if (!(await this.checkSecondFactor(c, user, factor))) {
          await this.recordFailure(c, user.id);
          return "invalid_totp";
        }
      }
      await c.query("UPDATE app_user SET failed_logins = 0, locked_until = NULL WHERE id = $1", [user.id]);
      return { ok: await fn(c) };
    });
    if (typeof outcome === "string") throw new ApiError(outcome);
    return outcome.ok;
  }

  /** True for a fresh TOTP code (then remembered) or an unused recovery code (then spent). */
  private async checkSecondFactor(c: pg.PoolClient, user: { id: string; totp_secret: string | null; totp_last_step: string | null }, factor: SecondFactor): Promise<boolean> {
    if (factor.totpCode && user.totp_secret) {
      const lastStep = user.totp_last_step === null ? null : Number(user.totp_last_step);
      const step = verifyTotp(this.box.open(user.totp_secret, user.id), factor.totpCode, this.now(), lastStep);
      if (step === null) return false;
      await c.query("UPDATE app_user SET totp_last_step = $2 WHERE id = $1", [user.id, step]);
      return true;
    }
    if (factor.recoveryCode) {
      const used = await c.query("UPDATE recovery_code SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL", [
        user.id,
        hashToken(factor.recoveryCode),
      ]);
      return used.rowCount === 1;
    }
    return false;
  }

  private async replaceRecoveryCodes(c: pg.PoolClient, userId: string): Promise<string[]> {
    await c.query("DELETE FROM recovery_code WHERE user_id = $1", [userId]);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    for (const code of codes) await c.query("INSERT INTO recovery_code (user_id, code_hash) VALUES ($1, $2)", [userId, hashToken(code)]);
    return codes.map(formatRecoveryCode);
  }

  private async createSession(c: pg.PoolClient, userId: string, tenantId: string): Promise<NewSession> {
    const token = randomBytes(32).toString("base64url");
    await c.query("INSERT INTO session (token_hash, user_id, tenant_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))", [
      hashToken(token),
      userId,
      tenantId,
      SESSION_MAX_AGE_SECONDS,
    ]);
    return { token, maxAgeSeconds: SESSION_MAX_AGE_SECONDS };
  }

  private async recordFailure(c: pg.PoolClient, userId: string): Promise<void> {
    await c.query(
      `UPDATE app_user
       SET failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
           locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
       WHERE id = $1`,
      [userId, MAX_FAILED_LOGINS, LOCK_MINUTES],
    );
  }
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505" && (err as { constraint?: string }).constraint === constraint;
}
