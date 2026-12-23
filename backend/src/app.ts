import type {
  ConcertListResponse,
  ConcertResponse,
  HealthResponse,
} from "@tbs/shared";
import express, { type Express } from "express";
import type { Logger } from "pino";
import { z } from "zod";
import type { Concerts } from "./concerts.ts";
import { ApiError, errorHandler, unknownRouteHandler } from "./errors.ts";
import type { Health } from "./health.ts";
import { logRequests } from "./request-log.ts";

export interface AppDependencies {
  logger: Logger;
  health: Health;
  concerts: Concerts;
}

export function createApp({ logger, health, concerts }: AppDependencies): Express {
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

  app.use(unknownRouteHandler);
  app.use(errorHandler);

  return app;
}

function parseId(value: string): string {
  const result = z.guid().safeParse(value);
  if (!result.success) {
    throw new ApiError(400, "INVALID_REQUEST", "The ID must be a UUID");
  }
  // One spelling, because the ID is also a cache key.
  return result.data.toLowerCase();
}
