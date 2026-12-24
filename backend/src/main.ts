import { pino } from "pino";
import { createApp } from "./app.ts";
import { createConcerts } from "./concerts.ts";
import { loadServerConfig } from "./config.ts";
import { createDatabase } from "./db/database.ts";
import { createHealth } from "./health.ts";
import { createSimulatedProvider } from "./payment-provider.ts";
import { createPayments } from "./payments.ts";
import { createReservations } from "./reservations.ts";
import { createSweeper } from "./sweeper.ts";

const SHUTDOWN_TIMEOUT_MS = 15_000;

const config = loadServerConfig();
const logger = pino({ level: config.LOG_LEVEL });
const db = createDatabase({
  url: config.DATABASE_URL,
  poolSize: config.DATABASE_POOL_SIZE,
  logger,
});
const payments = createPayments({
  db,
  provider: createSimulatedProvider({ declineRate: config.PAYMENT_DECLINE_RATE }),
  logger,
});
const sweeper = createSweeper({ db, payments, logger });
const app = createApp({
  logger,
  health: createHealth({ db }),
  concerts: createConcerts({
    db,
    availabilityCacheMs: config.AVAILABILITY_CACHE_MS,
  }),
  reservations: createReservations({ db }),
  payments,
});

const server = app.listen(config.PORT, (error) => {
  if (error) {
    logger.fatal({ err: error }, "could not start");
    process.exit(1);
  }
  logger.info({ port: config.PORT }, "listening");
  sweeper.start();
});

let stopping = false;

/** Finishes open requests and the sweep, then closes the database pool they were using. */
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "shutting down");
  setTimeout(() => {
    logger.error("could not finish in time, exiting anyway");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  // close() drops only the connections idle right now. Without this, one kept
  // alive by a client would delay shutdown and could go on sending requests.
  const closeIdle = setInterval(() => server.closeIdleConnections(), 50);
  await Promise.all([
    new Promise((resolve) => server.close(resolve)),
    sweeper.stop(),
  ]);
  clearInterval(closeIdle);
  await db.destroy();
  logger.info("shut down");
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
