import type {
  ConcertListResponse,
  ConcertResponse,
  HealthResponse,
  MyReservationsResponse,
  ReservationResponse,
} from "@tbs/shared";
import express, { type Express, type Request } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { Concerts } from "./concerts.ts";
import { errorHandler, invalidRequest, unknownRouteHandler } from "./errors.ts";
import type { Health } from "./health.ts";
import { fingerprintOf } from "./idempotency.ts";
import { logRequests } from "./request-log.ts";
import type { Payments } from "./payments.ts";
import type { Reservations } from "./reservations.ts";

export interface AppDependencies {
  logger: Logger;
  health: Health;
  concerts: Concerts;
  reservations: Reservations;
  payments: Pick<Payments, "confirm">;
}

export function createApp({
  logger,
  health,
  concerts,
  reservations,
  payments,
}: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(logRequests(logger));
  app.use(express.json());

  app.get("/health", async (_req, res) => {
    await health.check();
    res.json({ status: "ok" } satisfies HealthResponse);
  });

  app.get("/concerts", async (_req, res) => {
    res.json({
      concerts: await concerts.listUpcoming(),
    } satisfies ConcertListResponse);
  });

  app.get("/concerts/:id", async (req, res) => {
    res.json((await concerts.get(parseId(req.params.id))) satisfies ConcertResponse);
  });

  app.get("/me/reservations", async (req, res) => {
    res.json({
      reservations: await reservations.listLatest(parseUserId(req)),
    } satisfies MyReservationsResponse);
  });

  app.post("/reservations", async (req, res) => {
    const userId = parseUserId(req);
    const value = parseIdempotencyKey(req);
    const request = parseHoldRequest(req.body);
    const reservation = await reservations.hold(userId, request, {
      value,
      fingerprint: fingerprintOf(req.method, req.path, request),
    });
    res.status(201).json(reservation satisfies ReservationResponse);
  });

  app.get("/reservations/:id", async (req, res) => {
    const userId = parseUserId(req);
    res.json(
      (await reservations.get(userId, parseId(req.params.id))) satisfies ReservationResponse,
    );
  });

  app.post("/reservations/:id/confirm", async (req, res) => {
    const userId = parseUserId(req);
    const id = parseId(req.params.id);
    const value = parseIdempotencyKey(req);
    const request = parseConfirmRequest(req.body);
    const reservation = await payments.confirm(userId, id, request, {
      value,
      // Not `req.path`, which can spell the same ID in capitals.
      fingerprint: fingerprintOf(req.method, `/reservations/${id}/confirm`, request),
    });
    res.json(reservation satisfies ReservationResponse);
  });

  app.post("/reservations/:id/cancel", async (req, res) => {
    const userId = parseUserId(req);
    res.json(
      (await reservations.cancel(
        userId,
        parseId(req.params.id),
      )) satisfies ReservationResponse,
    );
  });

  app.use(unknownRouteHandler);
  app.use(errorHandler);

  return app;
}

// One spelling of each UUID, because they are also used as keys.
const uuid = z.guid().toLowerCase();

// Postgres cannot store a null character, so no seat has one.
const seatLabel = z.string().regex(/^[^\0]+$/);

const holdRequest = z
  .object({
    concertId: uuid,
    seats: z.array(seatLabel).refine(isUnique, "Each seat can be named once").default([]),
    quantities: z
      .array(z.object({ tierId: uuid, quantity: z.int().positive() }))
      .refine(
        (quantities) => isUnique(quantities.map(({ tierId }) => tierId)),
        "Each tier can be named once",
      )
      .default([]),
  })
  .refine(({ seats, quantities }) => seats.length + quantities.length > 0, {
    message: "Choose at least one ticket",
  });

const confirmRequest = z.object({
  totalCents: z.int().nonnegative(),
  outcome: z.enum(["success", "decline"]).optional(),
});

const parseId = (value: string) => parse(uuid, value, "The ID must be a UUID");

/** Identifies the user, but proves nothing: there is no login. */
const parseUserId = (req: Request) =>
  parse(uuid, req.get("X-User-Id"), "The X-User-Id header must be a UUID");

const parseIdempotencyKey = (req: Request) =>
  parse(
    z.string().min(1).max(255),
    req.get("Idempotency-Key"),
    "The Idempotency-Key header must have 1 to 255 characters",
  );

const parseHoldRequest = (body: unknown) => parse(holdRequest, body);

const parseConfirmRequest = (body: unknown) => parse(confirmRequest, body);

function parse<T extends z.ZodType>(
  schema: T,
  value: unknown,
  message?: string,
): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw invalidRequest(message ?? z.prettifyError(result.error));
  }
  return result.data;
}

function isUnique(values: string[]): boolean {
  return new Set(values).size === values.length;
}
