import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from "@nestjs/common";
import {
  assignTransactionSchema,
  chargeGenerationSchema,
  type ChargeGenerationResult,
  type PaymentAssignment,
  type RentCharge,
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

  /** `open=true` lists only charges that are not fully paid: the open items. */
  @Get("rent-charges")
  list(@Auth() auth: AuthContext, @Query("tenancyId") tenancyId?: string, @Query("open") open?: string): Promise<RentCharge[]> {
    if (open !== undefined && open !== "true" && open !== "false") throw new ApiError("validation_failed", ["open"]);
    return this.finance.listCharges(auth.tenantId, { tenancyId: tenancyId === undefined ? undefined : parseId(tenancyId), openOnly: open === "true" });
  }

  @Post("bank-transactions/:id/assign")
  @HttpCode(200)
  assign(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<PaymentAssignment> {
    return this.finance.assignTransaction(auth.tenantId, parseId(id), parseBody(assignTransactionSchema, body).tenancyId);
  }
}
