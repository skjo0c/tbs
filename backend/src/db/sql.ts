import type { Database } from "./database.ts";

/**
 * The one place for raw SQL. Add a small named fragment here only when Knex's
 * query builder cannot express something.
 */

/** Resolves if the database answers within the timeout. */
export async function ping(db: Database, timeoutMs: number): Promise<void> {
  await db.raw("select 1").timeout(timeoutMs);
}
