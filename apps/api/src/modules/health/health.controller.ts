import { Controller, Get, HttpException, HttpStatus, Inject } from "@nestjs/common";
import type pg from "pg";
import { PG_POOL } from "../../common/tokens.js";

/** Liveness and readiness in one: the API is healthy only when it can reach the database. */
@Controller("health")
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  @Get()
  async check(): Promise<{ status: "ok" }> {
    try {
      await this.pool.query("SELECT 1");
    } catch {
      throw new HttpException({ status: "unavailable" }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: "ok" };
  }
}
