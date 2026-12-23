import { pino } from "pino";
import { expect, test } from "vitest";
import { serve } from "./server.ts";

const failingHealth = {
  check: async () => {
    throw new Error("disk on fire");
  },
};

test("each response carries a request ID that finds its log lines", async () => {
  const lines: string[] = [];
  const logger = pino({ level: "info" }, { write: (line) => lines.push(line) });
  const url = await serve({ health: failingHealth, logger });

  const first = await fetch(`${url}/health`);
  const second = await fetch(`${url}/health`);

  const id = first.headers.get("x-request-id");
  expect(id).toBeTruthy();
  expect(second.headers.get("x-request-id")).not.toBe(id);
  const logged = lines
    .map((line) => JSON.parse(line))
    .filter((line) => line.req?.id === id);
  expect(logged).toHaveLength(1);
  expect(logged[0]).toMatchObject({
    req: { method: "GET", url: "/health" },
    res: { statusCode: 500 },
    err: { message: "disk on fire" },
  });
});
