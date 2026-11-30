import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { APP_CONFIG, type AppConfig } from "./config.js";

/** JSON body limit; bank statements are sent as JSON text and can be a few megabytes. */
export const JSON_BODY_LIMIT = "6mb";

/**
 * Headers for every API answer. The API serves JSON to the web server only,
 * so nothing may be framed, sniffed, cached or loaded by a browser. No CORS
 * headers are sent: browsers cannot read API answers from other origins.
 */
function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
}

/** Settings shared by the server and the tests. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<AppConfig>(APP_CONFIG);
  // Which proxies may report the client address in X-Forwarded-For (Express syntax).
  app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.useBodyParser("json", { limit: JSON_BODY_LIMIT });
}
