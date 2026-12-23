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
