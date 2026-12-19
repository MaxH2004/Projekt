import { createEmailSender } from "@hv/integrations";
import { Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../../common/config.js";
import { RateLimiter } from "../../common/rate-limit.js";
import { EMAIL_SENDER } from "../../common/tokens.js";
import { IdentityController } from "./identity.controller.js";
import { IdentityService } from "./identity.service.js";
import { SessionGuard } from "./session.guard.js";

@Module({
  controllers: [IdentityController],
  providers: [
    IdentityService,
    SessionGuard,
    RateLimiter,
    {
      provide: EMAIL_SENDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => createEmailSender(config.email),
    },
  ],
  exports: [IdentityService, SessionGuard, RateLimiter, EMAIL_SENDER],
})
export class IdentityModule {}
