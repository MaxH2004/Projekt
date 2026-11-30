import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import {
  bankAccountInputSchema,
  bankImportSchema,
  bankTransactionQuerySchema,
  type BankAccount,
  type BankImportResult,
  type BankTransactionView,
} from "@hv/contracts";
import { ApiError, parseBody } from "../../common/api-error.js";
import { parseId } from "../../common/tenant-db.js";
import { Auth, SessionGuard, type AuthContext } from "../identity/index.js";
import { BankingService } from "./banking.service.js";

@Controller()
@UseGuards(SessionGuard)
export class BankingController {
  constructor(private readonly banking: BankingService) {}

  @Get("bank-accounts")
  listAccounts(@Auth() auth: AuthContext): Promise<BankAccount[]> {
    return this.banking.listAccounts(auth.tenantId);
  }

  @Post("bank-accounts")
  createAccount(@Auth() auth: AuthContext, @Body() body: unknown): Promise<BankAccount> {
    return this.banking.createAccount(auth.tenantId, parseBody(bankAccountInputSchema, body));
  }

  @Post("bank-accounts/:id/imports")
  @HttpCode(200)
  importStatement(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<BankImportResult> {
    return this.banking.importStatement(auth.tenantId, parseId(id), parseBody(bankImportSchema, body).content);
  }

  @Get("bank-transactions")
  listTransactions(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<BankTransactionView[]> {
    const parsed = bankTransactionQuerySchema.safeParse(query);
    if (!parsed.success) throw new ApiError("validation_failed", [...new Set(parsed.error.issues.map((i) => i.path.join(".")))]);
    return this.banking.listTransactions(auth.tenantId, parsed.data);
  }
}
