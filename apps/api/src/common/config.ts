import type { EmailSettings, FileStorageSettings } from "@hv/integrations";

export interface OAuthGoogleConfig {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface OAuthAppleConfig {
  readonly clientId: string;
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: string;
}

export interface OAuthMicrosoftConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tenant: string;
}

export interface OAuthConfig {
  readonly google?: OAuthGoogleConfig;
  readonly apple?: OAuthAppleConfig;
  readonly microsoft?: OAuthMicrosoftConfig;
}

export interface AppConfig {
  readonly databaseUrl: string;
  /** Base64 of 32 random bytes; encrypts TOTP secrets at rest. */
  readonly authSecretKey: string;
  /** Session cookies are sent over HTTPS only. Turn off only for local development. */
  readonly cookieSecure: boolean;
  /** Name shown in authenticator apps. */
  readonly totpIssuer: string;
  /** Optional public origin (e.g. https://app.example.com) allowed for OAuth redirect URIs. */
  readonly publicOrigin?: string;
  /** Outgoing e-mail provider: none, fake (tests/dev), external, brevo. */
  readonly email: EmailSettings;
  /** Where uploaded files go: none, local (FILE_STORAGE_DIR), fake (tests), s3 (S3_* settings). */
  readonly fileStorage: FileStorageSettings;
  /** Receipt/invoice OCR provider: none, fake (tests/dev), external. */
  readonly documentExtractionProvider?: string;
  /** Configured OAuth 2.0 / OIDC quick-login providers (Google, Apple, Microsoft). */
  readonly oauth?: OAuthConfig;
}

export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const google =
    env.OAUTH_GOOGLE_CLIENT_ID && env.OAUTH_GOOGLE_CLIENT_SECRET
      ? { clientId: env.OAUTH_GOOGLE_CLIENT_ID, clientSecret: env.OAUTH_GOOGLE_CLIENT_SECRET }
      : undefined;
  const apple =
    env.OAUTH_APPLE_CLIENT_ID && env.OAUTH_APPLE_TEAM_ID && env.OAUTH_APPLE_KEY_ID && env.OAUTH_APPLE_PRIVATE_KEY
      ? {
          clientId: env.OAUTH_APPLE_CLIENT_ID,
          teamId: env.OAUTH_APPLE_TEAM_ID,
          keyId: env.OAUTH_APPLE_KEY_ID,
          privateKey: env.OAUTH_APPLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
        }
      : undefined;
  const microsoft =
    env.OAUTH_MICROSOFT_CLIENT_ID && env.OAUTH_MICROSOFT_CLIENT_SECRET
      ? {
          clientId: env.OAUTH_MICROSOFT_CLIENT_ID,
          clientSecret: env.OAUTH_MICROSOFT_CLIENT_SECRET,
          tenant: env.OAUTH_MICROSOFT_TENANT ?? "common",
        }
      : undefined;
  return {
    databaseUrl: required("DATABASE_URL"),
    authSecretKey: required("AUTH_SECRET_KEY"),
    cookieSecure: env.COOKIE_SECURE !== "false",
    totpIssuer: env.TOTP_ISSUER ?? "UnitWerk",
    publicOrigin: env.PUBLIC_ORIGIN?.trim().replace(/\/$/, "") || undefined,
    email: {
      kind: env.EMAIL_PROVIDER ?? "none",
      brevo:
        env.BREVO_API_KEY && env.EMAIL_FROM
          ? {
              apiKey: env.BREVO_API_KEY,
              senderEmail: env.EMAIL_FROM,
              senderName: env.EMAIL_FROM_NAME || undefined,
            }
          : undefined,
    },
    fileStorage: {
      kind: env.FILE_STORAGE ?? "none",
      directory: env.FILE_STORAGE_DIR,
      s3: {
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        bucket: env.S3_BUCKET,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
      },
    },
    documentExtractionProvider: env.DOCUMENT_EXTRACTION_PROVIDER ?? "none",
    oauth: { google, apple, microsoft },
  };
}
