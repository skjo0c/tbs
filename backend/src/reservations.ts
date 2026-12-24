import type {
  HoldRequest,
  HoldShortfall,
  LimitExceeded,
  ReservationResponse,
  ReservationStatus,
} from "@tbs/shared";
import type { Knex } from "knex";
import { concertNotFound, toSummary } from "./concerts.ts";
import type { Database } from "./db/database.ts";
import {
  clockTime,
  itemPrice,
  lockUserAndConcert,
  secondsFromNow,
  ticketIsFree,
} from "./db/sql.ts";
import { ApiError, invalidRequest } from "./errors.ts";
import { once, type IdempotencyKey } from "./idempotency.ts";
import { compareSeatLabels } from "./seat-order.ts";

const HOLD_SECONDS = 5 * 60;

/** For one user, across all of a concert's tiers together. */
const MAX_TICKETS_PER_CONCERT = 10;

/** How many reservations a user's list goes back. */
const MAX_LISTED = 50;

export interface Reservations {
  /**
   * Holds every ticket asked for, or none of them. Doing it again with the same
   * key repeats the first result, whether that was a hold or a 409.
   */
  hold(
    userId: string,
    request: Required<HoldRequest>,
    key: IdempotencyKey,
  ): Promise<ReservationResponse>;
  /** Rejects with a 404 if there is none, or it is another user's. */
  get(userId: string, id: string): Promise<ReservationResponse>;
  /** The user's latest reservations, newest first. */
  listLatest(userId: string): Promise<ReservationResponse[]>;
  /** Gives up a hold, even during a payment, and puts its tickets back on sale. */
  cancel(userId: string, id: string): Promise<ReservationResponse>;
}

interface TierRow {
  id: string;
  name: string;
  seated: boolean;
}

interface TicketRow {
  id: string;
  tier_id: string;
  seat_label: string | null;
}

interface ReservationRow {
  id: string;
  status: ReservationStatus;
  expires_at: Date;
  server_now: Date;
  concert_id: string;
  concert_name: string;
  concert_starts_at: Date;
}

interface ItemRow {
  reservation_id: string;
  tier_id: string;
  tier_name: string;
  price_cents: number;
  quantity: number;
  seat_labels: string[];
}

export function createReservations({ db }: { db: Database }): Reservations {
  return {
    hold: (userId, request, key) =>
      once(db, userId, key, async (trx) => {
        const tiers = await checkRequest(trx, request);
        await checkLimit(trx, userId, request);
        const tickets = await claim(trx, request, tiers);
        const id = await save(trx, userId, request.concertId, tickets);
        return readReservation(trx, userId, id);
      }),
    get: (userId, id) => readReservation(db, userId, id),
    listLatest: async (userId) =>
      withItems(
        db,
        await reservationRows(db, userId)
          .orderBy([
            { column: "reservations.created_at", order: "desc" },
            "reservations.id",
          ])
          .limit(MAX_LISTED),
      ),
    cancel: (userId, id) =>
      db.transaction(async (trx) => {
        // First, so that nobody can lock another user's tickets.
        await readReservation(trx, userId, id);
        await lockReservation(trx, id);
        const { status } = await readReservation(trx, userId, id);
        if (status !== "held") {
          throw notHeld(status, {
            confirmed: "This reservation is paid for, so it cannot be cancelled",
          });
        }
        await trx("tickets")
          .where({ reservation_id: id })
          .update({ status: "available", reservation_id: null });
        await trx("reservations").where({ id }).update({ status: "cancelled" });
        return readReservation(trx, userId, id);
      }),
  };
}

/**
 * Rejects a request that could never succeed, and one for a concert that has
 * started. Returns the concert's tiers by ID.
 */
async function checkRequest(
  trx: Knex.Transaction,
  { concertId, seats, quantities }: Required<HoldRequest>,
): Promise<Map<string, TierRow>> {
  const concert: { starts_at: Date; now: Date } | undefined = await trx("concerts")
    .select("starts_at", { now: trx.fn.now() })
    .where({ id: concertId })
    .first();
  if (!concert) throw concertNotFound();

  const tierRows: TierRow[] = await trx("tiers")
    .select("id", "name", "seated")
    .where({ concert_id: concertId });
  const tiers = new Map(tierRows.map((tier) => [tier.id, tier]));
  for (const { tierId } of quantities) {
    const tier = tiers.get(tierId);
    if (!tier) throw invalidRequest(`This concert has no tier ${tierId}`);
    if (tier.seated) {
      throw invalidRequest(`${tier.name} is seated, so choose its seats by label`);
    }
  }

  const known: { seat_label: string }[] = await trx("tickets")
    .select("seat_label")
    .where({ concert_id: concertId })
    .whereIn("seat_label", seats);
  const unknown = without(seats, known);
  if (unknown.length > 0) {
    throw invalidRequest(`This concert has no seat ${unknown.join(", ")}`);
  }

  if (concert.starts_at <= concert.now) {
    throw new ApiError(
      409,
      "CONCERT_CLOSED",
      "This concert has started, so its tickets can no longer be held",
    );
  }
  return tiers;
}

const without = (labels: string[], rows: { seat_label: string | null }[]) => {
  const found = new Set(rows.map(({ seat_label }) => seat_label));
  return labels.filter((label) => !found.has(label));
};

/**
 * Rejects a request that would take the user over the limit. Holds the lock on
 * the user and concert from here on, so that parallel holds are counted.
 */
async function checkLimit(
  trx: Knex.Transaction,
  userId: string,
  { concertId, seats, quantities }: Required<HoldRequest>,
): Promise<void> {
  // Separate from the count, which must see what was committed while this waited.
  await lockUserAndConcert(trx, userId, concertId);
  // By the actual time, as when a payment settles, so that they agree on whether
  // a hold has expired.
  const counted: { total?: number | null } | undefined = await trx("reservations")
    .join("reservation_items", "reservation_items.reservation_id", "reservations.id")
    .where({ user_id: userId, concert_id: concertId })
    .where((counts) =>
      counts
        .where({ status: "confirmed" })
        .orWhere((held) =>
          held.where({ status: "held" }).where("expires_at", ">", clockTime(trx)),
        ),
    )
    .sum({ total: "quantity" })
    .first();
  const alreadyHas = counted?.total ?? 0;

  const requested = quantities.reduce((sum, { quantity }) => sum + quantity, seats.length);
  if (alreadyHas + requested > MAX_TICKETS_PER_CONCERT) {
    throw new ApiError(409, "LIMIT_EXCEEDED", limitMessage(alreadyHas), {
      details: { limit: MAX_TICKETS_PER_CONCERT, alreadyHas } satisfies LimitExceeded,
    });
  }
}

function limitMessage(alreadyHas: number): string {
  const limit = `You can have up to ${MAX_TICKETS_PER_CONCERT} tickets for a concert`;
  if (alreadyHas === 0) return limit;
  const left = Math.max(0, MAX_TICKETS_PER_CONCERT - alreadyHas);
  return `${limit}. You already have ${alreadyHas}, so you can hold ${left === 0 ? "no" : left} more`;
}

/**
 * Locks every ticket asked for, or rejects with all that are missing. They
 * stay free until `save` gives them an owner.
 */
async function claim(
  trx: Knex.Transaction,
  { concertId, seats, quantities }: Required<HoldRequest>,
  tiers: Map<string, TierRow>,
): Promise<TicketRow[]> {
  const claimed: TicketRow[] = await freeTickets(trx)
    .where({ concert_id: concertId })
    .whereIn("seat_label", seats);
  const shortfall: HoldShortfall = {
    seats: without(seats, claimed).sort(compareSeatLabels),
    tiers: [],
  };

  for (const { tierId, quantity } of quantities) {
    const tickets: TicketRow[] = await freeTickets(trx)
      .where({ tier_id: tierId })
      .limit(quantity);
    claimed.push(...tickets);
    if (tickets.length < quantity) {
      shortfall.tiers.push({
        id: tierId,
        name: tiers.get(tierId)!.name,
        requested: quantity,
        available: tickets.length,
      });
    }
  }

  if (shortfall.seats.length > 0) {
    throw new ApiError(409, "SEATS_UNAVAILABLE", "Some of these seats are taken", {
      details: shortfall,
    });
  }
  if (shortfall.tiers.length > 0) {
    throw new ApiError(
      409,
      "INSUFFICIENT_INVENTORY",
      "There are not enough tickets left",
      { details: shortfall },
    );
  }
  return claimed;
}

/** Skips tickets that another request is claiming, so that nobody waits. */
const freeTickets = (trx: Knex.Transaction) =>
  trx("tickets")
    .select("id", "tier_id", "seat_label")
    .where(ticketIsFree(trx))
    .forUpdate()
    .skipLocked();

async function save(
  trx: Knex.Transaction,
  userId: string,
  concertId: string,
  tickets: TicketRow[],
): Promise<string> {
  const [reservation] = await trx("reservations")
    .insert({
      user_id: userId,
      concert_id: concertId,
      expires_at: secondsFromNow(trx, HOLD_SECONDS),
    })
    .returning<{ id: string }[]>("id");
  const { id } = reservation!;

  await trx("tickets")
    .whereIn("id", tickets.map((ticket) => ticket.id))
    .update({ status: "held", reservation_id: id });

  const tierIds = new Set(tickets.map(({ tier_id }) => tier_id));
  await trx("reservation_items").insert(
    [...tierIds].map((tier_id) => {
      const inTier = tickets.filter((ticket) => ticket.tier_id === tier_id);
      return {
        reservation_id: id,
        tier_id,
        quantity: inTier.length,
        seat_labels: inTier
          .flatMap(({ seat_label }) => seat_label ?? [])
          .sort(compareSeatLabels),
      };
    }),
  );
  return id;
}

type EndedStatus = Exclude<ReservationStatus, "held">;

const NOT_HELD: Record<EndedStatus, { code: string; message: string }> = {
  confirmed: { code: "ALREADY_CONFIRMED", message: "This reservation is already paid for" },
  cancelled: { code: "RESERVATION_CANCELLED", message: "This reservation was cancelled" },
  expired: { code: "HOLD_EXPIRED", message: "The five minutes ran out" },
};

/** Refuses something that only a hold allows. `messages` replace the usual ones. */
export const notHeld = (
  status: EndedStatus,
  messages: Partial<Record<EndedStatus, string>> = {},
) =>
  new ApiError(409, NOT_HELD[status].code, messages[status] ?? NOT_HELD[status].message);

/**
 * Locks a reservation and its tickets, so that whether it is still held can be
 * checked and acted on. Without the tickets' locks, another hold could claim
 * them if this one expired between the check and the commit. Always in this
 * order, to avoid deadlocks.
 */
export async function lockReservation(trx: Knex.Transaction, id: string): Promise<void> {
  await trx("tickets")
    .select("id")
    .where({ reservation_id: id })
    .orderBy("id")
    .forUpdate();
  await trx("reservations").select("id").where({ id }).forUpdate();
}

/** Rejects with a 404 if there is none, or it is another user's. */
export async function readReservation(
  db: Knex,
  userId: string,
  id: string,
): Promise<ReservationResponse> {
  const rows: ReservationRow[] = await reservationRows(db, userId).where({
    "reservations.id": id,
  });
  const [reservation] = await withItems(db, rows);
  if (!reservation) {
    throw new ApiError(404, "RESERVATION_NOT_FOUND", "There is no such reservation");
  }
  return reservation;
}

const reservationRows = (db: Knex, userId: string) =>
  db("reservations")
    .join("concerts", "concerts.id", "reservations.concert_id")
    .select("reservations.id", "reservations.status", "reservations.expires_at", {
      server_now: clockTime(db),
      concert_id: "concerts.id",
      concert_name: "concerts.name",
      concert_starts_at: "concerts.starts_at",
    })
    .where({ "reservations.user_id": userId });

/** Adds what each reservation chose, keeping their order. */
async function withItems(
  db: Knex,
  rows: ReservationRow[],
): Promise<ReservationResponse[]> {
  const items: ItemRow[] = await db("reservation_items")
    .join("tiers", "tiers.id", "reservation_items.tier_id")
    .select("reservation_id", "tier_id", "quantity", "seat_labels", {
      price_cents: itemPrice(db),
      tier_name: "tiers.name",
    })
    .whereIn("reservation_id", rows.map(({ id }) => id))
    .orderBy([{ column: "price_cents", order: "desc" }, "tier_name"]);
  return rows.map((row) =>
    toResponse(row, items.filter(({ reservation_id }) => reservation_id === row.id)),
  );
}

function toResponse(row: ReservationRow, items: ItemRow[]): ReservationResponse {
  return {
    id: row.id,
    status:
      row.status === "held" && row.expires_at <= row.server_now
        ? "expired"
        : row.status,
    concert: toSummary({
      id: row.concert_id,
      name: row.concert_name,
      starts_at: row.concert_starts_at,
    }),
    expiresAt: row.expires_at.toISOString(),
    serverNow: row.server_now.toISOString(),
    items: items.map((item) => ({
      tierId: item.tier_id,
      tierName: item.tier_name,
      priceCents: item.price_cents,
      quantity: item.quantity,
      seats: item.seat_labels,
    })),
    totalCents: items.reduce(
      (total, { price_cents, quantity }) => total + price_cents * quantity,
      0,
    ),
  };
}
