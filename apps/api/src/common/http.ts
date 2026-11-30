import type { NestExpressApplication } from "@nestjs/platform-express";

/** JSON body limit; bank statements are sent as JSON text and can be a few megabytes. */
export const JSON_BODY_LIMIT = "6mb";

/** Settings shared by the server and the tests. */
export function configureApp(app: NestExpressApplication): void {
  app.useBodyParser("json", { limit: JSON_BODY_LIMIT });
}
