import { Controller, Get, Query, Res, UseGuards } from "@nestjs/common";
import { taxYearQuerySchema, type AnlageVReport, type Section35aReport } from "@hv/contracts";
import type { Response } from "express";
import { parseBody } from "../../common/api-error.js";
import { Auth, SessionGuard, type AuthContext } from "../identity/index.js";
import { TaxService } from "./tax.service.js";

@Controller("tax")
@UseGuards(SessionGuard)
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @Get("anlage-v")
  anlageV(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<AnlageVReport> {
    const q = parseBody(taxYearQuerySchema, query);
    return this.tax.anlageV(auth.tenantId, q.year, q.propertyId);
  }

  @Get("anlage-v/csv")
  async anlageVCsv(@Auth() auth: AuthContext, @Query() query: Record<string, string>, @Res() res: Response): Promise<void> {
    const q = parseBody(taxYearQuerySchema, query);
    const csv = await this.tax.anlageVCsv(auth.tenantId, q.year, q.propertyId);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="anlage-v-${q.year}.csv"`);
    res.end(csv);
  }

  @Get("section-35a")
  section35a(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<Section35aReport> {
    const q = parseBody(taxYearQuerySchema, query);
    return this.tax.section35a(auth.tenantId, q.year, q.propertyId);
  }
}
