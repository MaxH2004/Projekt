import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ConfigModule } from "./common/config.module.js";
import { DatabaseModule } from "./common/database.module.js";
import { RequestContextInterceptor } from "./common/request-context.js";
import { BankingModule } from "./modules/banking/index.js";
import { FinanceModule } from "./modules/finance/index.js";
import { HealthModule } from "./modules/health/index.js";
import { IdentityModule } from "./modules/identity/index.js";
import { MeteringModule } from "./modules/metering/index.js";
import { OrganizationModule } from "./modules/organization/index.js";
import { PropertyModule } from "./modules/property/index.js";
import { TenancyModule } from "./modules/tenancy/index.js";

@Module({
  imports: [ConfigModule, DatabaseModule, HealthModule, IdentityModule, PropertyModule, TenancyModule, MeteringModule, FinanceModule, BankingModule, OrganizationModule],
  providers: [{ provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor }],
})
export class AppModule {}
