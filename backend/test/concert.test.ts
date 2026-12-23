import type { ConcertResponse, ErrorResponse } from "@tbs/shared";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createTestDatabase } from "./database.ts";
import { serve } from "./server.ts";

const HOUR = 60 * 60_000;
const CONCERT = "0b8f0c86-54a5-4d0c-9d0c-6d5f0a3b7e01";
const VIP = "1c9f1d97-65b6-4e1d-8e1d-7e6f1b4c8f11";
const GENERAL = "2dafe2a8-76c7-4f2e-9f2e-8f7a2c5d9a12";
const RESERVATION = "3ebf03b9-87d8-4a3f-8a3f-9a8b3d6eab13";

let db: Database;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(() => db("concerts").delete());
afterAll(() => db.destroy());

const serveConcerts = (availabilityCacheMs = 0) =>
  serve({ concerts: createConcerts({ db, availabilityCacheMs }) });

async function getConcert(url: string, id = CONCERT): Promise<ConcertResponse> {
  const response = await fetch(`${url}/concerts/${id}`);
  expect(response.status).toBe(200);
  return (await response.json()) as ConcertResponse;
}

/** A concert with VIP seats A1, A2 and A10, and four General Admission tickets. */
async function insertConcert(startsAt = new Date(Date.now() + HOUR)) {
  await db("concerts").insert({ id: CONCERT, name: "Test", starts_at: startsAt });
  await db("tiers").insert([
    { id: GENERAL, concert_id: CONCERT, name: "General Admission", price_cents: 1_000, seated: false },
    { id: VIP, concert_id: CONCERT, name: "VIP", price_cents: 10_000, seated: true },
  ]);
  await db("tickets").insert([
    ...["A10", "A2", "A1"].map((seat_label) => ({
      concert_id: CONCERT,
      tier_id: VIP,
      seat_label,
    })),
    ...Array.from({ length: 4 }, () => ({ concert_id: CONCERT, tier_id: GENERAL })),
  ]);
}

const take = (seat_label: string, status: "held" | "sold") =>
  db("tickets")
    .where({ concert_id: CONCERT, seat_label })
    .update({ status, reservation_id: RESERVATION });

test("GET /concerts/:id gives each tier's price and availability, and each seat", async () => {
  const startsAt = new Date(Date.now() + HOUR);
  await insertConcert(startsAt);

  expect(await getConcert(await serveConcerts())).toEqual({
    id: CONCERT,
    name: "Test",
    startsAt: startsAt.toISOString(),
    closed: false,
    tiers: [
      {
        id: VIP,
        name: "VIP",
        priceCents: 10_000,
        available: 3,
        seated: true,
        seats: [
          { label: "A1", taken: false },
          { label: "A2", taken: false },
          { label: "A10", taken: false },
        ],
      },
      {
        id: GENERAL,
        name: "General Admission",
        priceCents: 1_000,
        available: 4,
        seated: false,
      },
    ],
  });
});

test("a seat is taken whether its ticket is held or sold, and is not counted", async () => {
  await insertConcert();
  await take("A1", "held");
  await take("A10", "sold");

  const { tiers } = await getConcert(await serveConcerts());

  expect(tiers[0]).toMatchObject({
    available: 1,
    seats: [
      { label: "A1", taken: true },
      { label: "A2", taken: false },
      { label: "A10", taken: true },
    ],
  });
  expect(tiers[1]).toMatchObject({ available: 4 });
  expect(JSON.stringify(tiers)).not.toMatch(/held|sold/);
});

test("a sold-out tier has none available", async () => {
  await insertConcert();
  await db("tickets")
    .where({ tier_id: GENERAL })
    .update({ status: "sold", reservation_id: RESERVATION });

  const { tiers } = await getConcert(await serveConcerts());

  expect(tiers.map(({ name, available }) => [name, available])).toEqual([
    ["VIP", 3],
    ["General Admission", 0],
  ]);
});

test("a started concert can still be read, and is closed", async () => {
  await insertConcert(new Date(Date.now() - 1_000));

  expect(await getConcert(await serveConcerts())).toMatchObject({ closed: true });
});

test.each([
  ["an ID that is not a UUID is a 400", "not-a-uuid", 400, "INVALID_REQUEST"],
  ["an unknown concert is a 404", RESERVATION, 404, "CONCERT_NOT_FOUND"],
])("%s", async (_name, id, status, code) => {
  const response = await fetch(`${await serveConcerts()}/concerts/${id}`);

  expect(response.status).toBe(status);
  const { error } = (await response.json()) as ErrorResponse;
  expect(error).toEqual({ code, message: expect.any(String) });
});

test("availability is reused for the cache time, then read again", async () => {
  await insertConcert();
  const url = await serveConcerts(500);
  const available = async () => (await getConcert(url)).tiers[0]?.available;
  expect(await available()).toBe(3);

  await take("A1", "held");

  expect(await available()).toBe(3);
  await expect.poll(available, { timeout: 5_000 }).toBe(2);
});

test("a ticket has an owner exactly when it is not available", async () => {
  await insertConcert();
  const seat = () => db("tickets").where({ seat_label: "A1" });

  await expect(seat().update({ status: "held" })).rejects.toThrow(
    "tickets_owner_unless_available",
  );
  await expect(seat().update({ reservation_id: RESERVATION })).rejects.toThrow(
    "tickets_owner_unless_available",
  );
});

test("a concert cannot have the same seat twice", async () => {
  await insertConcert();

  await expect(
    db("tickets").insert({ concert_id: CONCERT, tier_id: VIP, seat_label: "A1" }),
  ).rejects.toThrow("unique");
});
