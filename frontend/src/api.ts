import type {
  ConcertListResponse,
  ConcertResponse,
  ErrorResponse,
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

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, { signal });
  // Not JSON when something other than the API answered, such as the dev proxy.
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body !== null) return body as T;
  if (isErrorResponse(body)) throw new ApiError(response.status, body.error);
  throw new Error("The API cannot be reached");
}

function isErrorResponse(body: unknown): body is ErrorResponse {
  return typeof body === "object" && body !== null && "error" in body;
}

export const getConcerts = (signal: AbortSignal) =>
  get<ConcertListResponse>("/concerts", signal);

export const getConcert = (id: string, signal: AbortSignal) =>
  get<ConcertResponse>(`/concerts/${encodeURIComponent(id)}`, signal);
