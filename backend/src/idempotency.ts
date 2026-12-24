import { createHash } from "node:crypto";
import type { Knex } from "knex";
import type { Database } from "./db/database.ts";
import { secondsFromNow } from "./db/sql.ts";
import { ApiError } from "./errors.ts";

const KEY_LASTS_SECONDS = 24 * 60 * 60;

/** Marks a request, so that sending it again repeats its result, not its work. */
export interface IdempotencyKey {
  /** Chosen by the client. Two users can choose the same one. */
  value: string;
  /** Tells whether a later request with the key is the same one. */
  fingerprint: string;
}

export const fingerprintOf = (method: string, path: string, body: unknown) =>
  createHash("sha256").update(JSON.stringify([method, path, body])).digest("hex");

/** What a request came to, as it is saved. */
type Result<T> =
  | { value: T }
  | { error: { status: number; code: string; message: string; details?: unknown } };

/**
 * Does the work in a transaction, along with saving its result under the key.
 * If the key already has a result, repeats that instead. A 409 is a result too,
 * though what the work did before it is undone. After any other error nothing is
 * saved, so the key can be used again.
 */
export async function once<T>(
  db: Database,
  userId: string,
  key: IdempotencyKey,
  work: (trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
  const result = await db.transaction(async (trx): Promise<Result<T>> => {
    const row = { user_id: userId, key: key.value };
    if (!(await claimKey(trx, row, key.fingerprint))) {
      return savedResult<T>(trx, row, key.fingerprint);
    }
    const result = await attempt(trx, work);
    await trx("idempotency_keys").where(row).update({ result: JSON.stringify(result) });
    return result;
  });
  if ("value" in result) return result.value;
  const { status, code, message, details } = result.error;
  throw new ApiError(status, code, message, { details });
}

interface KeyRow {
  user_id: string;
  key: string;
}

/**
 * Takes the key if it is unused or too old. Otherwise returns false, with its row
 * locked. A parallel duplicate waits here until the first request has finished.
 */
async function claimKey(
  trx: Knex.Transaction,
  row: KeyRow,
  fingerprint: string,
): Promise<boolean> {
  const claimed = await trx("idempotency_keys")
    .insert({ ...row, fingerprint })
    .onConflict(["user_id", "key"])
    .merge({ fingerprint, result: null, created_at: trx.fn.now() })
    .where("idempotency_keys.created_at", "<=", secondsFromNow(trx, -KEY_LASTS_SECONDS))
    .returning("key");
  return claimed.length > 0;
}

async function savedResult<T>(
  trx: Knex.Transaction,
  row: KeyRow,
  fingerprint: string,
): Promise<Result<T>> {
  const saved: { fingerprint: string; result: Result<T> } = await trx("idempotency_keys")
    .select("fingerprint", "result")
    .where(row)
    .first();
  if (saved.fingerprint !== fingerprint) {
    throw new ApiError(
      422,
      "IDEMPOTENCY_MISMATCH",
      "This Idempotency-Key was already used for a different request",
    );
  }
  return saved.result;
}

/** Does the work in a savepoint, so that a 409 undoes it but not the key. */
async function attempt<T>(
  trx: Knex.Transaction,
  work: (trx: Knex.Transaction) => Promise<T>,
): Promise<Result<T>> {
  try {
    return { value: await trx.transaction(work) };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    const { status, code, message, details } = error;
    return { error: { status, code, message, details } };
  }
}
