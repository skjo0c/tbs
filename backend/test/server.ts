import type { AddressInfo } from "node:net";
import { pino } from "pino";
import { onTestFinished } from "vitest";
import { createApp, type AppDependencies } from "../src/app.ts";

/** Stand-ins for whatever a test does not pass in itself. */
const defaults: AppDependencies = {
  logger: pino({ level: "silent" }),
  health: { check: async () => {} },
  concerts: {
    listUpcoming: async () => [],
    get: async () => {
      throw new Error("No concerts were passed to serve()");
    },
  },
  reservations: {
    hold: async () => {
      throw new Error("No reservations were passed to serve()");
    },
    get: async () => {
      throw new Error("No reservations were passed to serve()");
    },
    listLatest: async () => {
      throw new Error("No reservations were passed to serve()");
    },
    cancel: async () => {
      throw new Error("No reservations were passed to serve()");
    },
  },
  payments: {
    confirm: async () => {
      throw new Error("No payments were passed to serve()");
    },
    recover: async () => {},
  },
};

/** Serves an app on a free port until the test ends, and returns its base URL. */
export async function serve(
  dependencies: Partial<AppDependencies>,
): Promise<string> {
  const app = createApp({ ...defaults, ...dependencies });
  const server = app.listen(0, "127.0.0.1");
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
