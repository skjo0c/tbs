import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import { createDatabase, type Database } from "../src/db/database.ts";
import { createHealth } from "../src/health.ts";
import { createTestDatabase } from "./database.ts";
import { serve } from "./server.ts";

let db: Database;
beforeAll(() => {
  db = createTestDatabase();
});
afterAll(() => db.destroy());

test("GET /health is 200 when the database answers", async () => {
  const url = await serve({ health: createHealth({ db }) });

  const response = await fetch(`${url}/health`);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});

test("GET /health is 503 when the database cannot be reached", async () => {
  const unreachable = createDatabase({
    url: "postgres://tbs:tbs@127.0.0.1:1/tbs_test",
    poolSize: 1,
  });
  onTestFinished(() => unreachable.destroy());
  const url = await serve({ health: createHealth({ db: unreachable }) });

  const response = await fetch(`${url}/health`);

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: {
      code: "DATABASE_UNAVAILABLE",
      message: "The database is not answering",
    },
  });
});
