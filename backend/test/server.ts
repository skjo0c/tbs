import type { AddressInfo } from "node:net";
import { pino } from "pino";
import { onTestFinished } from "vitest";
import { createApp, type AppDependencies } from "../src/app.ts";

/** Serves an app on a free port until the test ends, and returns its base URL. */
export async function serve(
  dependencies: Omit<AppDependencies, "logger"> & Partial<AppDependencies>,
): Promise<string> {
  const app = createApp({ logger: pino({ level: "silent" }), ...dependencies });
  const server = app.listen(0, "127.0.0.1");
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
