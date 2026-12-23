import { randomUUID } from "node:crypto";
import type { ErrorResponse, ReservationResponse } from "@tbs/shared";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createReservations } from "../src/reservations.ts";
import {
  ANA,
  availability,
  BEN,
  general,
  getReservation,
  hold,
  postCancel,
  postHold,
  read,
  readRefusal,
} from "./client.ts";
import { createTestDatabase } from "./database.ts";
import { CONCERT, GENERAL, insertConcert, VIP } from "./inventory.ts";
import { serve } from "./server.ts";

const OTHER_CONCERT = "5ad125db-a9fa-4c51-ac51-bcad5f80cd15";
const OTHER_TIER = "6be236ec-ba0b-4d62-bd62-cdbe6091de16";
const FIVE_MINUTES = 5 * 60_000;

let db: Database;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(() => db("concerts").delete());
afterAll(() => db.destroy());

/** A second concert, with one seat, Z1, and an unseated tier. */
async function insertOtherConcert() {
  const concert_id = OTHER_CONCERT;
  await db("concerts").insert({
    id: concert_id,
    name: "Other",
    starts_at: new Date(Date.now() + 60 * 60_000),
  });
  const seatedTier = randomUUID();
  await db("tiers").insert([
    { id: seatedTier, concert_id, name: "VIP", price_cents: 1, seated: true },
    { id: OTHER_TIER, concert_id, name: "General Admission", price_cents: 1, seated: false },
  ]);
  await db("tickets").insert([
    { concert_id, tier_id: seatedTier, seat_label: "Z1" },
    { concert_id, tier_id: OTHER_TIER, seat_label: null },
  ]);
}

const start = () =>
  serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
    reservations: createReservations({ db }),
  });

const expire = (reservationId: string) =>
  db("reservations")
    .where({ id: reservationId })
    .update({ expires_at: new Date(Date.now() - 1_000) });

test("a hold takes seats and unseated tickets across tiers for five minutes", async () => {
  await insertConcert(db);
  const url = await start();

  const reservation = await hold(url, ANA, { seats: ["A10", "A2"], ...general(3) });

  expect(reservation).toEqual({
    id: expect.any(String),
    status: "held",
    concert: { id: CONCERT, name: "Test", startsAt: expect.any(String) },
    expiresAt: expect.any(String),
    serverNow: expect.any(String),
    items: [
      { tierId: VIP, tierName: "VIP", priceCents: 10_000, quantity: 2, seats: ["A2", "A10"] },
      { tierId: GENERAL, tierName: "General Admission", priceCents: 1_000, quantity: 3, seats: [] },
    ],
    totalCents: 23_000,
  });
  const left = Date.parse(reservation.expiresAt) - Date.parse(reservation.serverNow);
  expect(left).toBeLessThanOrEqual(FIVE_MINUTES);
  expect(left).toBeGreaterThan(FIVE_MINUTES - 5_000);
  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 1 });
});

test("a hold can be read back by its user, at the current price", async () => {
  await insertConcert(db);
  const url = await start();
  const held = await hold(url, ANA, { seats: ["A1"], ...general(2) });
  await db("tiers").where({ id: GENERAL }).update({ price_cents: 1_500 });

  const reservation = await read<ReservationResponse>(
    await getReservation(url, ANA, held.id),
    200,
  );

  expect(reservation).toMatchObject({
    id: held.id,
    status: "held",
    expiresAt: held.expiresAt,
    items: [{ priceCents: 10_000 }, { priceCents: 1_500 }],
    totalCents: 13_000,
  });
  expect(Date.parse(reservation.serverNow)).toBeGreaterThanOrEqual(
    Date.parse(held.serverNow),
  );
});

test("another user's reservation is a 404, like one that does not exist", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, general(1));

  const theirs = await read<ErrorResponse>(await getReservation(url, BEN, id), 404);
  const unknown = await read<ErrorResponse>(
    await getReservation(url, BEN, randomUUID()),
    404,
  );

  expect(theirs.error.code).toBe("RESERVATION_NOT_FOUND");
  expect(theirs).toEqual(unknown);
});

test.each([
  ["missing", {}],
  ["malformed", { "X-User-Id": "ana" }],
])("reservation endpoints refuse a %s X-User-Id", async (_name, headers) => {
  await insertConcert(db);
  const url = await start();

  const responses = [
    await fetch(`${url}/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ concertId: CONCERT, ...general(1) }),
    }),
    await fetch(`${url}/reservations/${randomUUID()}`, { headers }),
    await fetch(`${url}/me/reservations`, { headers }),
    await fetch(`${url}/reservations/${randomUUID()}/cancel`, { method: "POST", headers }),
  ];

  for (const response of responses) {
    const { error } = await read<ErrorResponse>(response, 400);
    expect(error).toEqual({
      code: "INVALID_REQUEST",
      message: expect.stringContaining("X-User-Id"),
    });
  }
});

test.each<[string, unknown]>([
  ["no body", undefined],
  ["no tickets", { concertId: CONCERT }],
  ["empty choices", { concertId: CONCERT, seats: [], quantities: [] }],
  ["a malformed concert ID", { concertId: "x", ...general(1) }],
  ["a quantity of zero", { concertId: CONCERT, ...general(0) }],
  ["a fractional quantity", { concertId: CONCERT, ...general(1.5) }],
  ["the same seat twice", { concertId: CONCERT, seats: ["A1", "A1"] }],
  [
    "the same tier twice",
    {
      concertId: CONCERT,
      quantities: [...general(1).quantities, ...general(2).quantities],
    },
  ],
  [
    "a quantity for a seated tier",
    { concertId: CONCERT, quantities: [{ tierId: VIP, quantity: 1 }] },
  ],
  [
    "a tier from another concert",
    { concertId: CONCERT, quantities: [{ tierId: OTHER_TIER, quantity: 1 }] },
  ],
  ["a seat from another concert", { concertId: CONCERT, seats: ["A1", "Z1"] }],
  ["a seat no database could hold", { concertId: CONCERT, seats: ["A\0"] }],
])("a hold with %s is a 400 and holds nothing", async (_name, body) => {
  await insertConcert(db);
  await insertOtherConcert();
  const url = await start();

  const { error } = await read<ErrorResponse>(await postHold(url, ANA, body), 400);

  expect(error.code).toBe("INVALID_REQUEST");
  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
});

test("a hold on an unknown concert is a 404", async () => {
  const url = await start();

  const { error } = await read<ErrorResponse>(
    await postHold(url, ANA, { concertId: CONCERT, ...general(1) }),
    404,
  );

  expect(error.code).toBe("CONCERT_NOT_FOUND");
});

test("a hold on a started concert is refused", async () => {
  await insertConcert(db, { startsAt: new Date(Date.now() - 1_000) });
  const url = await start();

  const { error } = await read<ErrorResponse>(
    await postHold(url, ANA, { concertId: CONCERT, ...general(1) }),
    409,
  );

  expect(error.code).toBe("CONCERT_CLOSED");
});

test("a failed hold lists every taken seat and short tier, and holds nothing", async () => {
  await insertConcert(db);
  const url = await start();
  await hold(url, ANA, { seats: ["A10", "A2"], ...general(3) });

  const { error } = await read<ErrorResponse>(
    await postHold(url, BEN, {
      concertId: CONCERT,
      seats: ["A10", "A1", "A2"],
      ...general(2),
    }),
    409,
  );

  expect(error).toEqual({
    code: "SEATS_UNAVAILABLE",
    message: expect.any(String),
    details: {
      seats: ["A2", "A10"],
      tiers: [{ id: GENERAL, name: "General Admission", requested: 2, available: 1 }],
    },
  });
  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 1 });
});

test("a hold that is only short of unseated tickets says so", async () => {
  await insertConcert(db);
  const url = await start();

  const { error } = await read<ErrorResponse>(
    await postHold(url, ANA, { concertId: CONCERT, seats: ["A1"], ...general(5) }),
    409,
  );

  expect(error).toMatchObject({
    code: "INSUFFICIENT_INVENTORY",
    details: {
      seats: [],
      tiers: [{ id: GENERAL, name: "General Admission", requested: 5, available: 4 }],
    },
  });
  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
});

test("a hold is expired once its time is up, and its tickets can be claimed at once", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await hold(url, ANA, { seats: ["A1", "A2"], ...general(4) });
  await expire(first.id);

  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
  await hold(url, BEN, { seats: ["A1", "A2"], ...general(4) });

  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 0 });
  // It still says what was chosen, though the tickets are now someone else's.
  expect(
    await read<ReservationResponse>(await getReservation(url, ANA, first.id), 200),
  ).toMatchObject({
    status: "expired",
    items: [
      { tierId: VIP, quantity: 2, seats: ["A1", "A2"] },
      { tierId: GENERAL, quantity: 4, seats: [] },
    ],
  });
});

test("a hold that would exceed 10 tickets for the concert is refused, across tiers", async () => {
  await insertConcert(db, { generalTickets: 20 });
  const url = await start();
  await hold(url, ANA, { seats: ["A1", "A2"], ...general(3) });
  await hold(url, ANA, general(3));

  const error = await readRefusal(
    await postHold(url, ANA, { concertId: CONCERT, seats: ["A10"], ...general(2) }),
    409,
    "LIMIT_EXCEEDED",
  );

  expect(error.details).toEqual({ limit: 10, alreadyHas: 8 });
  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 14 });
  // Exactly 10 is allowed.
  await hold(url, ANA, { seats: ["A10"], ...general(1) });
});

test("the limit is checked before availability, even for a single request", async () => {
  await insertConcert(db);
  const url = await start();
  await hold(url, BEN, { seats: ["A1"] });

  const error = await readRefusal(
    await postHold(url, ANA, { concertId: CONCERT, seats: ["A1"], ...general(10) }),
    409,
    "LIMIT_EXCEEDED",
  );

  expect(error.details).toEqual({ limit: 10, alreadyHas: 0 });
});

test("cancelled and expired reservations do not count towards the limit", async () => {
  await insertConcert(db, { generalTickets: 30 });
  const url = await start();
  const cancelled = await hold(url, ANA, general(6));
  await read(await postCancel(url, ANA, cancelled.id), 200);
  const expired = await hold(url, ANA, general(6));
  await expire(expired.id);

  await hold(url, ANA, general(10));
});

test("the limit is separate for each user and concert", async () => {
  await insertConcert(db, { generalTickets: 20 });
  await insertOtherConcert();
  const url = await start();
  await hold(url, ANA, general(10));

  await hold(url, BEN, general(10));
  await read(await postHold(url, ANA, { concertId: OTHER_CONCERT, seats: ["Z1"] }), 201);
});

test("parallel holds by one user never exceed the limit", async () => {
  await insertConcert(db, { vipSeats: [], generalTickets: 100 });
  const url = await start();

  const responses = await Promise.all(
    Array.from({ length: 20 }, () =>
      postHold(url, ANA, { concertId: CONCERT, ...general(3) }),
    ),
  );

  const statuses = responses.map(({ status }) => status);
  expect(statuses.sort()).toEqual([...Array(3).fill(201), ...Array(17).fill(409)]);
  expect(await availability(url)).toMatchObject({ "General Admission": 91 });
});

test("a seat that another request is claiming fails fast", async () => {
  await insertConcert(db);
  const url = await start();

  await db.transaction(async (trx) => {
    await trx("tickets").where({ seat_label: "A1" }).forUpdate();

    // Were this to wait for the lock, the test would time out.
    const { error } = await read<ErrorResponse>(
      await postHold(url, ANA, { concertId: CONCERT, seats: ["A1", "A2"] }),
      409,
    );
    expect(error.details).toEqual({ seats: ["A1"], tiers: [] });
  });
});

test("200 users racing for 100 seats, two to a seat: 100 win and no seat has two owners", async () => {
  const seats = Array.from({ length: 100 }, (_, n) => `A${n + 1}`);
  await insertConcert(db, { vipSeats: seats, generalTickets: 0 });
  const url = await start();

  const responses = await Promise.all(
    [...seats, ...seats].map((seat) =>
      postHold(url, randomUUID(), { concertId: CONCERT, seats: [seat] }),
    ),
  );

  const won = responses.filter(({ status }) => status === 201);
  expect(won).toHaveLength(100);
  expect(responses.filter(({ status }) => status === 409)).toHaveLength(100);
  const reservations = await Promise.all(
    won.map((response) => response.json() as Promise<ReservationResponse>),
  );
  const owned = reservations.flatMap(({ items }) => items.flatMap((item) => item.seats));
  expect(new Set(owned)).toEqual(new Set(seats));
});

test("racing for more General Admission than is left never oversells", async () => {
  await insertConcert(db, { vipSeats: [], generalTickets: 50 });
  const url = await start();

  const responses = await Promise.all(
    Array.from({ length: 60 }, () =>
      postHold(url, randomUUID(), { concertId: CONCERT, ...general(3) }),
    ),
  );

  const won = responses.filter(({ status }) => status === 201).length;
  expect(responses.filter(({ status }) => status === 409)).toHaveLength(60 - won);
  expect(won).toBeGreaterThan(0);
  expect(won).toBeLessThanOrEqual(16);
  expect(await availability(url)).toMatchObject({ "General Admission": 50 - 3 * won });
});

test("racing for an expired hold's seat gives it to one user", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await expire(id);

  const responses = await Promise.all(
    Array.from({ length: 30 }, () =>
      postHold(url, randomUUID(), { concertId: CONCERT, seats: ["A1"] }),
    ),
  );

  expect(responses.filter(({ status }) => status === 201)).toHaveLength(1);
  expect(responses.filter(({ status }) => status === 409)).toHaveLength(29);
});

test("the loser of overlapping seat choices holds nothing", async () => {
  await insertConcert(db, { vipSeats: ["A1", "A2", "A3"] });
  const url = await start();
  const choices = [
    ["A1", "A2"],
    ["A2", "A3"],
  ];

  const responses = await Promise.all(
    choices.map((seats, n) =>
      postHold(url, [ANA, BEN][n]!, { concertId: CONCERT, seats, ...general(1) }),
    ),
  );

  expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  const loser = responses.find(({ status }) => status === 409)!;
  expect(((await loser.json()) as ErrorResponse).error.details).toMatchObject({
    seats: ["A2"],
  });
  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 3 });
});
