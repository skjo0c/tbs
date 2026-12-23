import type {
  ConcertListResponse,
  ConcertResponse,
  ErrorResponse,
  HoldRequest,
  HoldShortfall,
  ReservationResponse,
} from "@tbs/shared";

/** An error response from the API. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, { code, message, details }: ErrorResponse["error"]) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  // Not JSON when something other than the API answered, such as the dev proxy.
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body !== null) return body as T;
  if (isErrorResponse(body)) throw new ApiError(response.status, body.error);
  throw new Error("The API cannot be reached");
}

/** The ID in the link is malformed or unknown, so asking again will not help. */
export const isBadLink = (error: Error | null) =>
  error instanceof ApiError && (error.status === 400 || error.status === 404);

export const retryUnlessBadLink = (failures: number, error: Error) =>
  !isBadLink(error) && failures < 3;

/** The API said no, so nothing changed. After any other error, it might have. */
export const isRefusal = (error: Error) =>
  error instanceof ApiError && error.status < 500;

/** What stopped a hold, if the error is about its tickets. */
export function shortfallOf(error: Error): HoldShortfall | null {
  const isShortfall =
    error instanceof ApiError &&
    (error.code === "SEATS_UNAVAILABLE" || error.code === "INSUFFICIENT_INVENTORY");
  return isShortfall ? (error.details as HoldShortfall) : null;
}

function isErrorResponse(body: unknown): body is ErrorResponse {
  return typeof body === "object" && body !== null && "error" in body;
}

export const getConcerts = (signal: AbortSignal) =>
  request<ConcertListResponse>("/concerts", { signal });

export const getConcert = (id: string, signal: AbortSignal) =>
  request<ConcertResponse>(`/concerts/${encodeURIComponent(id)}`, { signal });

export interface TimedReservation {
  reservation: ReservationResponse;
  /** When the hold runs out, on this page's `performance.now()` clock. */
  deadline: number;
}

/**
 * Turns the expiry into a time on the page's own steady clock, using only the
 * server's times, so that a wrong browser clock does not matter.
 */
function timed(reservation: ReservationResponse): TimedReservation {
  const msLeft =
    Date.parse(reservation.expiresAt) - Date.parse(reservation.serverNow);
  return { reservation, deadline: performance.now() + msLeft };
}

export const getReservation = async (
  userId: string,
  id: string,
  signal: AbortSignal,
) =>
  timed(
    await request<ReservationResponse>(`/reservations/${encodeURIComponent(id)}`, {
      signal,
      headers: { "X-User-Id": userId },
    }),
  );

export const holdTickets = async (userId: string, hold: HoldRequest) =>
  timed(
    await request<ReservationResponse>("/reservations", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-User-Id": userId },
      body: JSON.stringify(hold),
    }),
  );
