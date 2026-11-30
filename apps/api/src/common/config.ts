export interface AppConfig {
  readonly databaseUrl: string;
  /** Base64 of 32 random bytes; encrypts TOTP secrets at rest. */
  readonly authSecretKey: string;
  /** Session cookies are sent over HTTPS only. Turn off only for local development. */
  readonly cookieSecure: boolean;
  /** Name shown in authenticator apps. */
  readonly totpIssuer: string;
  /**
   * Proxies trusted to report the client address in X-Forwarded-For, in
   * Express's `trust proxy` syntax. Default: the web server on the same host.
   * Add the reverse proxy in front of the web server, which must set the header.
   */
  readonly trustProxy: string;
  /** Requests to login, registration and two-factor routes per client address in 15 minutes. */
  readonly authAttemptsPerWindow: number;
}

export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  return {
    databaseUrl: required("DATABASE_URL"),
    authSecretKey: required("AUTH_SECRET_KEY"),
    cookieSecure: env.COOKIE_SECURE !== "false",
    totpIssuer: env.TOTP_ISSUER ?? "Hausverwaltung",
    trustProxy: env.TRUST_PROXY ?? "loopback",
    authAttemptsPerWindow: positiveInt(env.AUTH_RATE_LIMIT, 30),
  };
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Expected a positive whole number, got ${value}`);
  return n;
}
