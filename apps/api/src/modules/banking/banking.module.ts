import { Module } from "@nestjs/common";
import { IdentityModule } from "../identity/index.js";
import { BankingController } from "./banking.controller.js";
import { BankingService } from "./banking.service.js";

@Module({ imports: [IdentityModule], controllers: [BankingController], providers: [BankingService] })
export class BankingModule {}
