import { createHash } from "node:crypto";
import type { Knex } from "knex";
import type { Database } from "./db/database.ts";
import { secondsFromNow } from "./db/sql.ts";
import { ApiError, paymentInProgress } from "./errors.ts";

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
export type Result<T> =
  | { value: T }
  | { error: { status: number; code: string; message: string; details?: unknown } };

export const failure = ({ status, code, message, details }: ApiError): Result<never> => ({
  error: { status, code, message, details },
});

/** Returns the value, or throws the error. */
export function unwrap<T>(result: Result<T>): T {
  if ("value" in result) return result.value;
  const { status, code, message, details } = result.error;
  throw new ApiError(status, code, message, { details });
}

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
    const first = await firstTime<T, T>(trx, row, key.fingerprint, work);
    if ("result" in first) return first.result;
    await writeResult(trx, row, first);
    return first;
  });
  return unwrap(result);
}

/**
 * Like `once`, for a payment, whose result comes after the transaction. `begin`
 * saves a payment attempt, and the key is saved with it. The caller then does the
 * rest, and calls `saveResult` in the transaction that ends the attempt. If it
 * ends without one, a repeat does begin another. Until then a repeat is refused.
 *
 * Returns the new attempt, or the result if there already is one.
 */
export async function beginOnce<A extends { id: string }, T>(
  db: Database,
  userId: string,
  key: IdempotencyKey,
  begin: (trx: Knex.Transaction) => Promise<A>,
): Promise<{ attempt: A } | { result: Result<T> }> {
  return db.transaction(async (trx) => {
    const row = { user_id: userId, key: key.value };
    const first = await firstTime<A, T>(trx, row, key.fingerprint, begin);
    if ("result" in first) return first;
    const attempt = first.value;
    await trx("idempotency_keys").where(row).update({ payment_attempt_id: attempt.id });
    return { attempt };
  });
}

/** Saves what a payment attempt came to, for repeats of the request that began it. */
export const saveResult = (
  trx: Knex.Transaction,
  attemptId: string,
  result: Result<unknown>,
) => writeResult(trx, { payment_attempt_id: attemptId }, result);

async function writeResult(
  trx: Knex.Transaction,
  row: KeyRow | { payment_attempt_id: string },
  result: Result<unknown>,
): Promise<void> {
  await trx("idempotency_keys").where(row).update({ result: JSON.stringify(result) });
}

/** Deletes keys that count as unused because of their age. */
export async function deleteOldKeys(db: Database): Promise<void> {
  await db("idempotency_keys")
    .where("created_at", "<=", secondsFromNow(db, -KEY_LASTS_SECONDS))
    .delete();
}

interface KeyRow {
  user_id: string;
  key: string;
}

/**
 * Takes the key and does the work, and returns its value for the caller to save.
 * Otherwise returns the key's result: an earlier one, or a 409 that it has saved.
 */
async function firstTime<V, T>(
  trx: Knex.Transaction,
  row: KeyRow,
  fingerprint: string,
  work: (trx: Knex.Transaction) => Promise<V>,
): Promise<{ value: V } | { result: Result<T> }> {
  if (!(await claimKey(trx, row, fingerprint))) {
    return { result: await savedResult<T>(trx, row, fingerprint) };
  }
  const done = await inSavepoint(trx, work);
  if ("value" in done) return done;
  await writeResult(trx, row, done);
  return { result: done };
}

/**
 * Takes the key if it is unused or too old, or if this same request began a payment
 * attempt that ended without a result. Otherwise returns false, with its row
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
    .merge({
      fingerprint,
      result: null,
      payment_attempt_id: null,
      created_at: trx.fn.now(),
    })
    .where((reusable) =>
      reusable
        .where("idempotency_keys.created_at", "<=", secondsFromNow(trx, -KEY_LASTS_SECONDS))
        .orWhere((released) =>
          released
            .where("idempotency_keys.fingerprint", fingerprint)
            .whereNull("idempotency_keys.result")
            // Must find an ended attempt, not just fail to find one in progress:
            // this cannot see an attempt that a parallel duplicate just began.
            .whereExists(
              trx("payment_attempts")
                .select("id")
                .where("payment_attempts.id", trx.ref("idempotency_keys.payment_attempt_id"))
                .whereNot("state", "in_progress"),
            ),
        ),
    )
    .returning("key");
  return claimed.length > 0;
}

async function savedResult<T>(
  trx: Knex.Transaction,
  row: KeyRow,
  fingerprint: string,
): Promise<Result<T>> {
  const saved: { fingerprint: string; result: Result<T> | null } = await trx("idempotency_keys")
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
  // Only a payment is saved before its result is.
  if (!saved.result) throw paymentInProgress();
  return saved.result;
}

/**
 * Does the work in a savepoint, so that a 409 undoes it but not the key. Waiting
 * for another payment is no result, because it soon ends.
 */
async function inSavepoint<T>(
  trx: Knex.Transaction,
  work: (trx: Knex.Transaction) => Promise<T>,
): Promise<Result<T>> {
  try {
    return { value: await trx.transaction(work) };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    if (error.code === "PAYMENT_IN_PROGRESS") throw error;
    return failure(error);
  }
}
