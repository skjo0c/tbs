import type {
  ConcertListResponse,
  ConcertResponse,
  ConfirmRequest,
  ErrorResponse,
  HoldRequest,
  HoldShortfall,
  MyReservationsResponse,
  PriceChange,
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

/** The new total, if the error is that the price changed. */
export const newTotalOf = (error: Error): number | null =>
  error instanceof ApiError && error.code === "PRICE_CHANGED"
    ? (error.details as PriceChange).totalCents
    : null;

function isErrorResponse(body: unknown): body is ErrorResponse {
  return typeof body === "object" && body !== null && "error" in body;
}

export const getConcerts = (signal: AbortSignal) =>
  request<ConcertListResponse>("/concerts", { signal });

export const getConcert = (id: string, signal: AbortSignal) =>
  request<ConcertResponse>(`/concerts/${encodeURIComponent(id)}`, { signal });

export const concertKey = (id: string) => ["concerts", id];

export const reservationKey = (userId: string, id: string) => [
  "reservations",
  userId,
  id,
];

export const myReservationsKey = (userId: string) => ["my-reservations", userId];

export interface TimedReservation {
  reservation: ReservationResponse;
  /** Milliseconds until the hold runs out. Never negative. */
  msLeft: () => number;
}

/**
 * Starts measuring, and returns the milliseconds since. Of the two clocks, the
 * steady one can stop while the computer sleeps and the other can be adjusted.
 * The larger is used, so that a hold that has run out is not shown as live.
 */
function stopwatch(): () => number {
  const steady = performance.now();
  const wall = Date.now();
  return () => Math.max(performance.now() - steady, Date.now() - wall);
}

/**
 * Counts down from the server's own times, so a wrong browser clock does not
 * matter. `elapsed` is the time since the server answered, or longer.
 */
function timed(
  reservation: ReservationResponse,
  elapsed = stopwatch(),
): TimedReservation {
  const msAtAnswer =
    Date.parse(reservation.expiresAt) - Date.parse(reservation.serverNow);
  return {
    reservation,
    msLeft: () => Math.max(0, msAtAnswer - elapsed()),
  };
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

export const getMyReservations = async (userId: string, signal: AbortSignal) => {
  const { reservations } = await request<MyReservationsResponse>("/me/reservations", {
    signal,
    headers: { "X-User-Id": userId },
  });
  return reservations.map((reservation) => timed(reservation));
};

const postReservation = async (
  userId: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  timed(
    await request<ReservationResponse>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-User-Id": userId, ...headers },
      body: JSON.stringify(body),
    }),
  );

const RETRY_DELAYS_MS = [500, 1_000, 2_000];

/**
 * Sends a request again if the API gave no answer. Only for one that is safe to
 * repeat. It gives up after a few seconds, so that nothing happens long after
 * the click.
 */
async function retryUnanswered<T>(send: () => Promise<T>): Promise<T> {
  let unanswered = false;
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await send();
    } catch (error) {
      // After a try without an answer, the payment in progress is probably that
      // one, so its result is worth waiting for.
      const stillPaying =
        unanswered && error instanceof ApiError && error.code === "PAYMENT_IN_PROGRESS";
      if (error instanceof ApiError && !stillPaying) throw error;
      unanswered = true;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return send();
}

/** Call once for each click. The retries share a key, so the work is done once. */
async function postOnce(userId: string, path: string, body: unknown) {
  const headers = { "Idempotency-Key": crypto.randomUUID() };
  // From the click, because a retry can get an answer first given to an earlier try.
  const elapsed = stopwatch();
  const { reservation } = await retryUnanswered(() =>
    postReservation(userId, path, body, headers),
  );
  return timed(reservation, elapsed);
}

/** Call once for each click. */
export const holdTickets = (userId: string, hold: HoldRequest) =>
  postOnce(userId, "/reservations", hold);

/** Call once for each click. */
export const payForHold = (userId: string, id: string, payment: ConfirmRequest) =>
  postOnce(userId, `/reservations/${encodeURIComponent(id)}/confirm`, payment);

export const cancelHold = (userId: string, id: string) =>
  postReservation(userId, `/reservations/${encodeURIComponent(id)}/cancel`);
