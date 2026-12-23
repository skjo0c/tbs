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
