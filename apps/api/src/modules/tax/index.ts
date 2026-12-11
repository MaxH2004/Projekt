import { Module } from "@nestjs/common";
import { IdentityModule } from "../identity/index.js";
import { TaxController } from "./tax.controller.js";
import { TaxService } from "./tax.service.js";

export { ANLAGE_V_ACCOUNT_MAP, formatAnlageVCsv } from "./anlage-v-mapping.js";
export { TaxService } from "./tax.service.js";

@Module({
  imports: [IdentityModule],
  controllers: [TaxController],
  providers: [TaxService],
  exports: [TaxService],
})
export class TaxModule {}
