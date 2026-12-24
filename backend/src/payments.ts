import type {
  ConfirmRequest,
  PriceChange,
  ReservationResponse,
} from "@tbs/shared";
import type { Knex } from "knex";
import type { Logger } from "pino";
import type { Database } from "./db/database.ts";
import { lockUserAndConcert, secondsFromNow } from "./db/sql.ts";
import { ApiError, paymentInProgress } from "./errors.ts";
import { forEachSafely } from "./for-each-safely.ts";
import {
  beginOnce,
  failure,
  saveResult,
  unwrap,
  type IdempotencyKey,
  type Result,
} from "./idempotency.ts";
import type { PaymentProvider } from "./payment-provider.ts";
import { lockReservation, notHeld, readReservation } from "./reservations.ts";

/** Far longer than an attempt can take, so whatever was running it has gone. */
const ABANDONED_AFTER_SECONDS = 60;

/** So that one slow refund does not hold up the others. */
const PARALLEL_REFUNDS = 5;

export interface Payments {
  /**
   * Charges the user for their hold and confirms it. Whenever it rejects, the
   * reservation was not confirmed by this attempt, and any charge is refunded
   * or saved as due a refund. Doing it again with the same key repeats the first
   * result, if that was a success, a 402 or a 409, and charges nothing.
   */
  confirm(
    userId: string,
    reservationId: string,
    request: ConfirmRequest,
    key: IdempotencyKey,
  ): Promise<ReservationResponse>;
  /**
   * Makes attempts that a crash left in progress due a refund, so that their
   * holds can be paid for again. Once `signal` is aborted, it starts nothing more.
   */
  abandonInterrupted(signal?: AbortSignal): Promise<void>;
  /**
   * Issues every refund that is due. One that fails stays due, for the next call.
   * Safe to run in parallel. Once `signal` is aborted, it starts nothing more.
   */
  issueRefunds(signal?: AbortSignal): Promise<void>;
}

export interface PaymentsDependencies {
  db: Database;
  provider: PaymentProvider;
  logger: Logger;
  /** How long to wait for the provider. */
  timeoutMs?: number | undefined;
}

interface Attempt {
  id: string;
  userId: string;
  reservationId: string;
  concertId: string;
  amountCents: number;
}

type AttemptState = "in_progress" | "succeeded" | "declined" | "refund_due" | "refunded";

/** ADR-0002 explains the three steps, and why the charge is in no transaction. */
export function createPayments({
  db,
  provider,
  logger,
  timeoutMs = 10_000,
}: PaymentsDependencies): Payments {
  async function charge(attempt: Attempt, outcome: ConfirmRequest["outcome"]) {
    try {
      return await within(
        timeoutMs,
        provider.charge({
          attemptId: attempt.id,
          amountCents: attempt.amountCents,
          outcome,
        }),
      );
    } catch (error) {
      // Nobody knows whether the user was charged.
      await finish(db, attempt.id, "refund_due");
      if (!(error instanceof TimeoutError)) throw error;
      throw new ApiError(
        504,
        "PAYMENT_TIMEOUT",
        "The payment took too long. If you were charged, you will be refunded",
        { cause: error },
      );
    }
  }

  /** If it rejects, the refund is still due. */
  async function refund(attemptId: string) {
    await within(timeoutMs, provider.refund(attemptId));
    await db("payment_attempts")
      .where({ id: attemptId, state: "refund_due" })
      .update({ state: "refunded" });
  }

  /** Issues refunds that are due. Those that fail are logged and stay due. */
  const refundAll = (attemptIds: string[], signal?: AbortSignal) =>
    forEachSafely(attemptIds, refund, {
      signal,
      concurrency: PARALLEL_REFUNDS,
      onError: (error, attemptId) =>
        logger.error({ err: error, attemptId }, "refund failed and is still due"),
    });

  async function decline(attempt: Attempt): Promise<Result<never>> {
    const declined = failure(
      new ApiError(402, "PAYMENT_DECLINED", "The payment was declined"),
    );
    await db.transaction(async (trx) => {
      if (await finish(trx, attempt.id, "declined")) {
        await saveResult(trx, attempt.id, declined);
      }
    });
    return declined;
  }

  /** Any result but a success leaves a refund due. */
  async function settle(attempt: Attempt): Promise<Result<ReservationResponse>> {
    try {
      return await db.transaction((trx) => settleIn(trx, attempt));
    } catch (error) {
      // The commit may have worked and only its reply been lost. If it is still
      // under way, this waits for it, because both change the attempt's row.
      if (await finish(db, attempt.id, "refund_due")) {
        await refundAll([attempt.id]);
        throw error;
      }
      return readResult(db, attempt);
    }
  }

  return {
    async confirm(userId, reservationId, { totalCents, outcome }, key) {
      const begun = await beginOnce<Attempt, ReservationResponse>(db, userId, key, (trx) =>
        begin(trx, userId, reservationId, totalCents),
      );
      if ("result" in begun) return unwrap(begun.result);
      const { attempt } = begun;

      if ((await charge(attempt, outcome)) === "declined") {
        return unwrap(await decline(attempt));
      }

      const result = await settle(attempt);
      if ("error" in result) await refundAll([attempt.id]);
      return unwrap(result);
    },

    async abandonInterrupted(signal) {
      const abandoned: { id: string }[] = await db("payment_attempts")
        .select("id")
        .where({ state: "in_progress" })
        .where("created_at", "<", secondsFromNow(db, -ABANDONED_AFTER_SECONDS));
      await forEachSafely(abandoned, ({ id }) => finish(db, id, "refund_due"), {
        signal,
        onError: (error, { id }) =>
          logger.error({ err: error, attemptId: id }, "could not abandon a payment attempt"),
      });
    },

    async issueRefunds(signal) {
      const due: { id: string }[] = await db("payment_attempts")
        .select("id")
        .where({ state: "refund_due" })
        .orderBy("created_at");
      await refundAll(due.map(({ id }) => id), signal);
    },
  };
}

/** Saves an attempt to charge for a hold, or rejects if it cannot be paid for now. */
async function begin(
  trx: Knex.Transaction,
  userId: string,
  reservationId: string,
  seenTotalCents: number,
): Promise<Attempt> {
  // Makes parallel confirms take turns, and wait for one that is settling.
  await trx("reservations").select("id").where({ id: reservationId }).forUpdate();
  const { status, concert, items, totalCents } = await readReservation(
    trx,
    userId,
    reservationId,
  );
  if (status !== "held") throw notHeld(status);

  const inProgress = await trx("payment_attempts")
    .select("id")
    .where({ reservation_id: reservationId, state: "in_progress" })
    .first();
  if (inProgress) throw paymentInProgress();

  if (totalCents !== seenTotalCents) {
    throw new ApiError(409, "PRICE_CHANGED", "The price has changed", {
      details: { totalCents } satisfies PriceChange,
    });
  }

  const [attempt] = await trx("payment_attempts")
    .insert({
      reservation_id: reservationId,
      amount_cents: totalCents,
      unit_prices: Object.fromEntries(
        items.map(({ tierId, priceCents }) => [tierId, priceCents]),
      ),
    })
    .returning<{ id: string }[]>("id");
  return {
    id: attempt!.id,
    userId,
    reservationId,
    concertId: concert.id,
    amountCents: totalCents,
  };
}

/**
 * Confirms the reservation if it is still held, or else makes the charge due a
 * refund. Saves the result, unless something else had already ended the attempt.
 */
async function settleIn(
  trx: Knex.Transaction,
  attempt: Attempt,
): Promise<Result<ReservationResponse>> {
  const reservation = { id: attempt.reservationId };
  // As a hold does, and before the tickets. Otherwise, if this one expires before
  // the commit, a parallel hold would not count it towards the user's limit.
  await lockUserAndConcert(trx, attempt.userId, attempt.concertId);
  await lockReservation(trx, reservation.id);

  const { status } = await readReservation(trx, attempt.userId, reservation.id);
  const held = status === "held";
  const ended = await finish(trx, attempt.id, held ? "succeeded" : "refund_due");
  if (ended && held) {
    await trx("tickets").where({ reservation_id: reservation.id }).update({ status: "sold" });
    await trx("reservations")
      .where(reservation)
      .update({ status: "confirmed", payment_attempt_id: attempt.id });
    await savePricePaid(trx, attempt);
  }
  const result = await readResult(trx, attempt);
  if (ended) await saveResult(trx, attempt.id, result);
  return result;
}

async function savePricePaid(trx: Knex.Transaction, { id, reservationId }: Attempt) {
  const { unit_prices }: { unit_prices: Record<string, number> } = await trx(
    "payment_attempts",
  )
    .select("unit_prices")
    .where({ id })
    .first();
  for (const [tier_id, price_paid_cents] of Object.entries(unit_prices)) {
    await trx("reservation_items")
      .where({ reservation_id: reservationId, tier_id })
      .update({ price_paid_cents });
  }
}

/** What a charged attempt that has ended came to. */
async function readResult(
  db: Knex,
  attempt: Attempt,
): Promise<Result<ReservationResponse>> {
  const row: { state: AttemptState } = await db("payment_attempts")
    .select("state")
    .where({ id: attempt.id })
    .first();
  const reservation = await readReservation(db, attempt.userId, attempt.reservationId);
  if (row.state === "succeeded") return { value: reservation };
  if (reservation.status === "held") {
    // Something else gave up on this attempt while it was being charged.
    return failure(
      new ApiError(
        504,
        "PAYMENT_TIMEOUT",
        "The payment took too long, so your charge is being refunded",
      ),
    );
  }
  return failure(
    notHeld(reservation.status, {
      expired:
        "The five minutes ran out during the payment, so your charge is being refunded",
      cancelled:
        "This reservation was cancelled during the payment, so your charge is being refunded",
      confirmed:
        "This reservation is already paid for, so your second charge is being refunded",
    }),
  );
}

/**
 * Ends an attempt that is in progress. Returns false if it had already ended.
 * Unless its result is saved too, this lets a repeat of its request begin another.
 */
async function finish(db: Knex, attemptId: string, state: AttemptState): Promise<boolean> {
  const changed = await db("payment_attempts")
    .where({ id: attemptId, state: "in_progress" })
    .update({ state });
  return changed === 1;
}

class TimeoutError extends Error {}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`No answer in ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
