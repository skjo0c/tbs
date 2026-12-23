import type { Knex } from "knex";

/**
 * The one place for raw SQL. Add a small named fragment here only when Knex's
 * query builder cannot express something.
 */

/**
 * Whether a row of `tickets` can be claimed: it is available, or its hold has
 * run out. Claims and availability both use this, so an expired hold's tickets
 * are back on sale at once, before anything has cleaned them up.
 *
 * Uses the transaction's start time, so that every query in one transaction
 * agrees. That can only be early, never treating a live hold as expired.
 */
export const ticketIsFree = (db: Knex) =>
  db.raw<boolean>(`(
    tickets.status = 'available'
    or (
      tickets.status = 'held'
      and exists (
        select 1 from reservations
        where reservations.id = tickets.reservation_id
          and reservations.expires_at <= now()
      )
    )
  )`);

/**
 * Waits for, then holds until the transaction ends, the lock on one user's
 * tickets for one concert. Pairs that share a hash only wait for each other.
 */
export const lockUserAndConcert = (
  trx: Knex.Transaction,
  userId: string,
  concertId: string,
) =>
  trx.raw("select pg_advisory_xact_lock(hashtextextended(?, 0))", [
    `${userId}:${concertId}`,
  ]);

/** The price of one ticket of a reservation's item: the price paid, if it was. */
export const itemPrice = (db: Knex) =>
  db.raw<number>("coalesce(reservation_items.price_paid_cents, tiers.price_cents)");

/** The actual time, even late in a transaction, where `now()` is its start. */
export const clockTime = (db: Knex) => db.raw<Date>("clock_timestamp()");

export const secondsFromNow = (db: Knex, seconds: number) =>
  db.raw<Date>("now() + make_interval(secs => ?)", [seconds]);
