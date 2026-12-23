import type { ConcertListResponse, HealthResponse } from "@tbs/shared";
import express, { type Express } from "express";
import type { Logger } from "pino";
import type { Concerts } from "./concerts.ts";
import { errorHandler, unknownRouteHandler } from "./errors.ts";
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

  app.use(unknownRouteHandler);
  app.use(errorHandler);

  return app;
}
