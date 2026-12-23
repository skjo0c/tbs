/** Types of the HTTP API, shared by the backend and the frontend. */

/** The body of every error response. */
export interface ErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/** `GET /health` when the database answers. Otherwise it is a 503 `ErrorResponse`. */
export interface HealthResponse {
  status: "ok";
}

export interface ConcertSummary {
  id: string;
  name: string;
  /** ISO 8601, in UTC. */
  startsAt: string;
}

/** `GET /concerts`: the concerts that have not started, soonest first. */
export interface ConcertListResponse {
  concerts: ConcertSummary[];
}

export interface Seat {
  /** Unique within the concert, such as "A12". */
  label: string;
  /** Held or sold. The API does not say which. */
  taken: boolean;
}

interface TierBase {
  id: string;
  name: string;
  priceCents: number;
  /** How many tickets can be chosen now. A guide only: another user may take them first. */
  available: number;
}

/** `seats` is in seat order. */
export type Tier =
  | (TierBase & { seated: true; seats: Seat[] })
  | (TierBase & { seated: false });

/** `GET /concerts/:id`. Tiers are dearest first. */
export interface ConcertResponse extends ConcertSummary {
  /** Whether the concert has started, so its tickets can no longer be held. */
  closed: boolean;
  tiers: Tier[];
}

/** The body of `POST /reservations`. It must choose at least one ticket. */
export interface HoldRequest {
  concertId: string;
  /** Labels of the chosen seats, in any of the concert's seated tiers. */
  seats?: string[];
  /** At most one entry for each unseated tier. */
  quantities?: { tierId: string; quantity: number }[];
}

export type ReservationStatus = "held" | "confirmed" | "cancelled" | "expired";

export interface ReservationItem {
  tierId: string;
  tierName: string;
  /** The tier's current price or, once confirmed, the price paid. */
  priceCents: number;
  quantity: number;
  /** Labels in seat order. Empty for an unseated tier. */
  seats: string[];
}

/**
 * `POST /reservations`, `GET /reservations/:id`, `POST /reservations/:id/confirm`
 * and `POST /reservations/:id/cancel`. Items are dearest first.
 */
export interface ReservationResponse {
  id: string;
  /** Expired as soon as a hold's time is up. */
  status: ReservationStatus;
  concert: ConcertSummary;
  /** ISO 8601, in UTC, as is `serverNow`. */
  expiresAt: string;
  /** The server's time when it answered, for a countdown that ignores the client's clock. */
  serverNow: string;
  items: ReservationItem[];
  totalCents: number;
}

/** `GET /me/reservations`: the user's latest 50, newest first. */
export interface MyReservationsResponse {
  reservations: ReservationResponse[];
}

/** An unseated tier with fewer tickets left than were asked for. */
export interface ShortTier {
  id: string;
  name: string;
  requested: number;
  available: number;
}

/**
 * The `details` of a `SEATS_UNAVAILABLE` or `INSUFFICIENT_INVENTORY` error:
 * everything that stopped the hold. The first code is used if any seat was taken.
 */
export interface HoldShortfall {
  /** Labels of the chosen seats that are taken, in seat order. */
  seats: string[];
  tiers: ShortTier[];
}

/** The `details` of a `LIMIT_EXCEEDED` error. */
export interface LimitExceeded {
  /** The most tickets one user can have for a concert, across all its tiers. */
  limit: number;
  /** How many the user has now, held or confirmed. */
  alreadyHas: number;
}

/** How the simulated payment should end. */
export type PaymentOutcome = "success" | "decline";

/** The body of `POST /reservations/:id/confirm`. */
export interface ConfirmRequest {
  /** The total the user was shown. No other amount is ever charged. */
  totalCents: number;
  /** Left to chance if absent. */
  outcome?: PaymentOutcome | undefined;
}

/** The `details` of a `PRICE_CHANGED` error. */
export interface PriceChange {
  /** The new total. */
  totalCents: number;
}
