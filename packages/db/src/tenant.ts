import type { Pool, PoolClient } from "pg";

/**
 * Runs `fn` in a transaction limited to one tenant, as role hv_app. Tenant and
 * role only apply to this transaction (SET LOCAL), so a pooled connection
 * cannot carry them into the next request.
 *
 * The login user of the environment must be a member of hv_app.
 */
export interface TenantTransactionOptions {
  /** Runs inside a consistent REPEATABLE READ READ ONLY snapshot (e.g. for data exports). */
  readonly readOnlySnapshot?: boolean;
}

export function withTenant<T>(
  pool: Pool,
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
  userId?: string,
  options?: TenantTransactionOptions,
): Promise<T> {
  return inTransaction(
    pool,
    async (client) => {
      await enterTenant(client, tenantId);
      // The audit log records who made a change; absent for jobs.
      if (userId) await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      return fn(client);
    },
    options?.readOnlySnapshot ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
  );
}

/**
 * Runs `fn` in a transaction as role hv_auth: users, memberships, sessions and
 * creating organizations. No tenant data is reachable.
 */
export function withIdentity<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (client) => {
    await client.query("SET LOCAL ROLE hv_auth");
    return fn(client);
  });
}

/** Switches the current transaction to tenant data of `tenantId`, as role hv_app. */
export async function enterTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query("SET LOCAL ROLE hv_app");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
}

async function inTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>, beginSql = "BEGIN"): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query(beginSql);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      broken = true;
    }
    throw err;
  } finally {
    client.release(broken);
  }
}
