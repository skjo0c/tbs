import type { ConcertListResponse, ConcertResponse } from "@tbs/shared";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createTestDatabase } from "./database.ts";
import { serve } from "./server.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let db: Database;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(() => db("concerts").delete());
afterAll(() => db.destroy());

const fromNow = (ms: number) => new Date(Date.now() + ms);

async function getConcerts(): Promise<ConcertListResponse> {
  const url = await serve({ concerts: createConcerts({ db, availabilityCacheMs: 0 }) });
  const response = await fetch(`${url}/concerts`);
  expect(response.status).toBe(200);
  return (await response.json()) as ConcertListResponse;
}

test("GET /concerts lists upcoming concerts, soonest first", async () => {
  const later = {
    id: "0b8f0c86-54a5-4d0c-9d0c-6d5f0a3b7e01",
    name: "Later",
    starts_at: fromNow(60 * DAY),
  };
  const sooner = {
    id: "f3a1d2c4-7b6e-4f58-8a9b-1c2d3e4f5a02",
    name: "Sooner",
    starts_at: fromNow(30 * DAY),
  };
  await db("concerts").insert([later, sooner]);

  expect(await getConcerts()).toEqual({
    concerts: [
      { id: sooner.id, name: "Sooner", startsAt: sooner.starts_at.toISOString() },
      { id: later.id, name: "Later", startsAt: later.starts_at.toISOString() },
    ],
  });
});

test("GET /concerts leaves out concerts that have started", async () => {
  await db("concerts").insert([
    { name: "Long over", starts_at: fromNow(-DAY) },
    { name: "Just started", starts_at: fromNow(-MINUTE) },
    { name: "About to start", starts_at: fromNow(MINUTE) },
  ]);

  const { concerts } = await getConcerts();

  expect(concerts.map(({ name }) => name)).toEqual(["About to start"]);
});

test("seeding twice leaves two concerts, 30 and 60 days ahead", async () => {
  await db.seed.run();
  const first = await getConcerts();
  await db.seed.run();

  expect(await getConcerts()).toEqual(first);
  const daysAhead = first.concerts.map(({ startsAt }) =>
    Math.round((Date.parse(startsAt) - Date.now()) / DAY),
  );
  expect(daysAhead).toEqual([30, 60]);
});

test("seeding twice gives each concert its three tiers and their tickets", async () => {
  await db.seed.run();
  await db.seed.run();
  const { concerts } = await getConcerts();
  const url = await serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
  });

  for (const { id } of concerts) {
    const response = await fetch(`${url}/concerts/${id}`);
    const { tiers } = (await response.json()) as ConcertResponse;
    const summary = tiers.map((tier) => {
      const labels = tier.seated ? tier.seats.map(({ label }) => label) : [];
      return [
        tier.name,
        tier.priceCents,
        tier.available,
        labels.length,
        labels[0],
        labels.at(-1),
      ];
    });
    expect(summary).toEqual([
      ["VIP", 10_000, 100, 100, "A1", "E20"],
      ["Front Row", 5_000, 500, 500, "F1", "O50"],
      ["General Admission", 1_000, 5_000, 0, undefined, undefined],
    ]);
  }
});
