import type { ConcertResponse, ConcertSummary, Seat } from "@tbs/shared";
import { cached } from "./cache.ts";
import type { Database } from "./db/database.ts";
import { ApiError } from "./errors.ts";

export interface Concerts {
  /** Concerts that have not started, soonest first. */
  listUpcoming(): Promise<ConcertSummary[]>;
  /**
   * A concert with its tiers and seats, started or not. Rejects with a 404 if
   * there is none. May be out of date by the cache time.
   */
  get(id: string): Promise<ConcertResponse>;
}

interface ConcertRow {
  id: string;
  name: string;
  starts_at: Date;
}

interface TierRow {
  id: string;
  name: string;
  price_cents: number;
  seated: boolean;
  available: number;
}

interface SeatRow {
  tier_id: string;
  seat_label: string;
  status: "available" | "held" | "sold";
}

export interface ConcertsDependencies {
  db: Database;
  /** How long this server reuses a concert's availability. 0 always reads it again. */
  availabilityCacheMs: number;
}

export function createConcerts({
  db,
  availabilityCacheMs,
}: ConcertsDependencies): Concerts {
  return {
    async listUpcoming() {
      const rows = await db<ConcertRow>("concerts")
        .select("id", "name", "starts_at")
        .where("starts_at", ">", db.fn.now())
        .orderBy(["starts_at", "id"]);
      return rows.map(toSummary);
    },
    get: cached(availabilityCacheMs, (id) => readConcert(db, id)),
  };
}

function readConcert(db: Database, id: string): Promise<ConcertResponse> {
  // One snapshot, so that the counts always agree with the seats.
  return db.transaction(
    async (trx) => {
      const concert: (ConcertRow & { now: Date }) | undefined = await trx("concerts")
        .select("id", "name", "starts_at", { now: trx.fn.now() })
        .where({ id })
        .first();
      if (!concert) {
        throw new ApiError(404, "CONCERT_NOT_FOUND", "There is no such concert");
      }

      const tiers = await trx("tiers")
        .leftJoin("tickets", (join) =>
          join
            .on("tickets.tier_id", "tiers.id")
            .andOnVal("tickets.status", "available"),
        )
        .select("tiers.id", "tiers.name", "tiers.price_cents", "tiers.seated")
        .count<TierRow[]>({ available: "tickets.id" })
        .where("tiers.concert_id", id)
        .groupBy("tiers.id")
        .orderBy([{ column: "tiers.price_cents", order: "desc" }, "tiers.name"]);

      const seats: SeatRow[] = await trx("tickets")
        .select("tier_id", "seat_label", "status")
        .where({ concert_id: id })
        .whereNotNull("seat_label");

      return {
        ...toSummary(concert),
        closed: concert.starts_at <= concert.now,
        tiers: tiers.map(({ id, name, price_cents, seated, available }) => {
          const tier = { id, name, priceCents: price_cents, available };
          return seated
            ? { ...tier, seated, seats: toSeats(seats.filter((seat) => seat.tier_id === id)) }
            : { ...tier, seated };
        }),
      };
    },
    { isolationLevel: "repeatable read", readOnly: true },
  );
}

const toSummary = ({ id, name, starts_at }: ConcertRow): ConcertSummary => ({
  id,
  name,
  startsAt: starts_at.toISOString(),
});

// Numeric, so that A2 comes before A10.
const seatOrder = new Intl.Collator("en", { numeric: true });

const toSeats = (rows: SeatRow[]): Seat[] =>
  rows
    .map(({ seat_label, status }) => ({
      label: seat_label,
      taken: status !== "available",
    }))
    .sort((a, b) => seatOrder.compare(a.label, b.label));
