import type pg from "pg";
import { describe, expect, it } from "vitest";
import { HealthController } from "./health.controller.js";

const poolThat = (query: () => Promise<unknown>) => ({ query }) as unknown as pg.Pool;

describe("HealthController", () => {
  it("reports ok when the database answers", async () => {
    await expect(new HealthController(poolThat(async () => ({ rows: [] }))).check()).resolves.toEqual({ status: "ok" });
  });

  it("answers 503 when the database is unreachable", async () => {
    const check = new HealthController(poolThat(() => Promise.reject(new Error("connection refused")))).check();
    await expect(check).rejects.toMatchObject({ status: 503, response: { status: "unavailable" } });
  });
});
