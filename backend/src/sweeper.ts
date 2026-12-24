import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "pino";
import type { Database } from "./db/database.ts";
import { clockTime } from "./db/sql.ts";
import { forEachSafely } from "./for-each-safely.ts";
import { deleteOldKeys } from "./idempotency.ts";
import type { Payments } from "./payments.ts";

const INTERVAL_MS = 30_000;

/**
 * Tidies expired holds and old idempotency keys, and recovers interrupted
 * payments. It can run on several
 * servers at once. What users see never depends on it, except that an
 * interrupted payment blocks its hold, and stays unrefunded, until it runs.
 */
export interface Sweeper {
  /** Does everything that is due now. Failures are logged, and it never rejects. */
  runOnce(): Promise<void>;
  /** Runs now, then again and again until stopped. */
  start(): void;
  /** Stops for good, once whatever is under way has finished. */
  stop(): Promise<void>;
}

export interface SweeperDependencies {
  db: Database;
  payments: Payments;
  logger: Logger;
  /** How long to wait between runs. */
  intervalMs?: number | undefined;
}

export function createSweeper({
  db,
  payments,
  logger,
  intervalMs = INTERVAL_MS,
}: SweeperDependencies): Sweeper {
  const stopping = new AbortController();
  const { signal } = stopping;

  async function expireHolds() {
    const overdue: { id: string }[] = await db("reservations")
      .select("id")
      .where({ status: "held" })
      .where("expires_at", "<=", clockTime(db))
      .orderBy("expires_at");
    await forEachSafely(overdue, ({ id }) => expire(db, id), {
      signal,
      onError: (error, { id }) =>
        logger.error({ err: error, reservationId: id }, "could not expire a hold"),
    });
  }

  async function run(job: () => Promise<void>) {
    try {
      await job();
    } catch (error) {
      logger.error({ err: error }, "sweep failed");
    }
  }

  async function repeat(job: () => Promise<void>) {
    while (!signal.aborted) {
      await run(job);
      // Rejects as soon as it is stopped, without waiting for the interval.
      await sleep(intervalMs, undefined, { signal }).catch(() => {});
    }
  }

  // Each repeats on its own, so that slow refunds do not delay the others.
  // An attempt abandoned in one run may be refunded only in the next.
  const jobs = [
    expireHolds,
    () => payments.abandonInterrupted(signal),
    () => payments.issueRefunds(signal),
    () => deleteOldKeys(db),
  ];
  let repeating: Promise<void>[] = [];

  return {
    async runOnce() {
      // In order, because abandoned attempts are then due a refund.
      for (const job of jobs) await run(job);
    },
    start() {
      repeating = jobs.map(repeat);
    },
    async stop() {
      stopping.abort();
      await Promise.all(repeating);
    },
  };
}

/**
 * Tidies one hold whose time has run out. The tickets come first, as when a
 * payment settles, so that the two cannot deadlock.
 */
async function expire(db: Database, id: string): Promise<void> {
  await db.transaction(async (trx) => {
    // Locking checks the status again, so a ticket that was just sold is not
    // matched. One that is locked is being paid for, cancelled or claimed.
    const tickets: { id: string }[] = await trx("tickets")
      .select("id")
      .where({ reservation_id: id, status: "held" })
      .forUpdate()
      .skipLocked();
    await trx("tickets")
      .whereIn("id", tickets.map((ticket) => ticket.id))
      .update({ status: "available", reservation_id: null });
  });
  // If it still owns a ticket, that was locked, and a later run looks again.
  await db("reservations")
    .where({ id, status: "held" })
    .whereNotExists(db("tickets").select("id").where({ reservation_id: id }))
    .update({ status: "expired" });
}
