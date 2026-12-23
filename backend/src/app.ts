import type { HealthResponse } from "@tbs/shared";
import express, { type Express } from "express";
import type { Logger } from "pino";
import { errorHandler, unknownRouteHandler } from "./errors.ts";
import type { Health } from "./health.ts";
import { logRequests } from "./request-log.ts";

export interface AppDependencies {
  logger: Logger;
  health: Health;
}

export function createApp({ logger, health }: AppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(logRequests(logger));
  app.use(express.json());

  app.get("/health", async (_req, res) => {
    await health.check();
    res.json({ status: "ok" } satisfies HealthResponse);
  });

  app.use(unknownRouteHandler);
  app.use(errorHandler);

  return app;
}
