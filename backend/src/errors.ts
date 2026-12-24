import type { ErrorResponse } from "@tbs/shared";
import type { ErrorRequestHandler, RequestHandler } from "express";

/** An error the client is meant to see. Anything else becomes a plain 500. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { details?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.status = status;
    this.code = code;
    this.details = options.details;
  }
}

export const invalidRequest = (message: string) =>
  new ApiError(400, "INVALID_REQUEST", message);

export const paymentInProgress = () =>
  new ApiError(409, "PAYMENT_IN_PROGRESS", "A payment is already in progress");

export const unknownRouteHandler: RequestHandler = (req) => {
  throw new ApiError(404, "NOT_FOUND", `No route for ${req.method} ${req.path}`);
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const { status, code, message, details } = toApiError(err);
  // The request logger includes this in the request's log line.
  if (status >= 500) res.err = err;
  const body: ErrorResponse = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
};

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (isClientError(err)) {
    return new ApiError(err.status, "INVALID_REQUEST", err.message);
  }
  return new ApiError(500, "INTERNAL_ERROR", "Something went wrong");
}

/** Express's own errors for bad requests, such as a malformed body or URL. */
function isClientError(err: unknown): err is Error & { status: number } {
  return (
    err instanceof Error &&
    "status" in err &&
    typeof err.status === "number" &&
    err.status >= 400 &&
    err.status < 500
  );
}
