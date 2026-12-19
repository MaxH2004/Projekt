import { config } from "./config";

const VALID_HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * Resolves the public origin for OAuth redirects safely:
 * prefers explicit `PUBLIC_ORIGIN`, otherwise validates forwarded proto/host strictly
 * to prevent Host-header spoofing and open redirects.
 */
export function resolvePublicOrigin(headersList: { get(name: string): string | null }, fallbackUrl?: string): string {
  if (config.publicOrigin) return config.publicOrigin;
  const proto = headersList.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const host = (headersList.get("x-forwarded-host") ?? headersList.get("host"))?.split(",")[0]?.trim();
  if ((proto === "http" || proto === "https") && host && VALID_HOST.test(host)) {
    return `${proto}://${host}`;
  }
  if (fallbackUrl) {
    try {
      const parsed = new URL(fallbackUrl);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && VALID_HOST.test(parsed.host)) {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  return "http://127.0.0.1:3000";
}
