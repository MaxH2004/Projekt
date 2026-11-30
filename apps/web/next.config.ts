import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

/**
 * Content-Security-Policy: everything only from the own origin. Inline scripts
 * and styles stay allowed because Next.js inlines its own (a nonce per request
 * would be needed, see docs/BACKLOG.md); scripts from other hosts, requests to
 * other hosts and plugins are blocked. The development server also needs eval
 * and a websocket for hot reload.
 */
const development = process.env.NODE_ENV !== "production";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${development ? " ws: wss:" : ""}`,
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Security headers for every page. */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  ...(process.env.COOKIE_SECURE === "false" ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // A self-contained server for the container image (infra/docker/Dockerfile);
  // the monorepo root is traced so the workspace packages come along.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  // Uploads go through server actions; the API accepts files up to 10 MB.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
