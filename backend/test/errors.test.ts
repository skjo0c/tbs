import { expect, test } from "vitest";
import { serve } from "./server.ts";

const health = { check: async () => {} };

test("an unknown route is a 404 in the standard error shape", async () => {
  const url = await serve({ health });

  const response = await fetch(`${url}/nowhere`);

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({
    error: { code: "NOT_FOUND", message: "No route for GET /nowhere" },
  });
});

test("an unexpected failure is a 500 that does not reveal its cause", async () => {
  const url = await serve({
    health: {
      check: async () => {
        throw new Error("secret");
      },
    },
  });

  const response = await fetch(`${url}/health`);

  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    error: { code: "INTERNAL_ERROR", message: "Something went wrong" },
  });
});

test("a body that is not valid JSON is a 400 in the standard error shape", async () => {
  const url = await serve({ health });

  const response = await fetch(`${url}/nowhere`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{oops",
  });

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: { code: "INVALID_REQUEST", message: expect.any(String) },
  });
});
