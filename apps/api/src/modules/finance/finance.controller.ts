import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import {
  assignTransactionSchema,
  chargeGenerationSchema,
  postTransactionSchema,
  type ChargeGenerationResult,
  type LedgerAccount,
  type PaymentAssignment,
  type RentItem,
  type TenancyBalance,
  type TransactionPosting,
  type UndoResult,
} from "@hv/contracts";
import { ApiError, parseBody } from "../../common/api-error.js";
import { parseId } from "../../common/tenant-db.js";
import { Auth, SessionGuard, type AuthContext } from "../identity/index.js";
import { FinanceService } from "./finance.service.js";

@Controller()
@UseGuards(SessionGuard)
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Post("rent-charges/generate")
  @HttpCode(200)
  generate(@Auth() auth: AuthContext, @Body() body: unknown): Promise<ChargeGenerationResult> {
    return this.finance.generateCharges(auth.tenantId, parseBody(chargeGenerationSchema, body).month);
  }

  /** Rent items per month and component; `open=true` lists the open items only. */
  @Get("rent-items")
  list(@Auth() auth: AuthContext, @Query("tenancyId") tenancyId?: string, @Query("open") open?: string): Promise<RentItem[]> {
    if (open !== undefined && open !== "true" && open !== "false") throw new ApiError("validation_failed", ["open"]);
    return this.finance.listItems(auth.tenantId, { tenancyId: tenancyId === undefined ? undefined : parseId(tenancyId), openOnly: open === "true" });
  }

  /** The organization's chart of accounts. */
  @Get("accounts")
  accounts(@Auth() auth: AuthContext): Promise<LedgerAccount[]> {
    return this.finance.accounts(auth.tenantId);
  }

  @Get("tenancies/:id/balance")
  balance(@Auth() auth: AuthContext, @Param("id") id: string): Promise<TenancyBalance> {
    return this.finance.balance(auth.tenantId, parseId(id));
  }

  @Post("bank-transactions/:id/assign")
  @HttpCode(200)
  assign(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<PaymentAssignment> {
    return this.finance.assign(auth.tenantId, parseId(id), parseBody(assignTransactionSchema, body));
  }

  @Post("bank-transactions/:id/post")
  @HttpCode(200)
  post(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<TransactionPosting> {
    return this.finance.post(auth.tenantId, parseId(id), parseBody(postTransactionSchema, body));
  }

  @Post("transaction-assignments/:id/undo")
  @HttpCode(200)
  undo(@Auth() auth: AuthContext, @Param("id") id: string): Promise<UndoResult> {
    return this.finance.undo(auth.tenantId, parseId(id));
  }
}
