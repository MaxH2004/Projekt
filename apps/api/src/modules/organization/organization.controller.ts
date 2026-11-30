import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import type { AuditEntry } from "@hv/contracts";
import { ApiError } from "../../common/api-error.js";
import { TenantDb } from "../../common/tenant-db.js";
import { Auth, SessionGuard, type AuthContext } from "../identity/index.js";

@Controller()
@UseGuards(SessionGuard)
export class OrganizationController {
  constructor(private readonly db: TenantDb) {}

  /** Changes to financial data, newest first (`limit` 1–500, default 100). */
  @Get("audit-log")
  auditLog(@Auth() auth: AuthContext, @Query("limit") limit?: string): Promise<AuditEntry[]> {
    const n = limit === undefined ? 100 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new ApiError("validation_failed", ["limit"]);
    return this.db.run(auth.tenantId, async (c) =>
      (
        await c.query<AuditEntry>(
          `SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, user_id AS "userId", table_name AS "tableName",
                  operation, row_id AS "rowId", data
           FROM audit_log ORDER BY at DESC, id LIMIT $1`,
          [n],
        )
      ).rows,
    );
  }
}
