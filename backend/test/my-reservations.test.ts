import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { Database } from "../src/db/database.ts";
import { createPayments } from "../src/payments.ts";
import { createReservations } from "../src/reservations.ts";
import {
  ANA,
  BEN,
  general,
  hold,
  listMine,
  postCancel,
  postConfirm,
  read,
} from "./client.ts";
import { createTestDatabase } from "./database.ts";
import { createFakeProvider } from "./fake-provider.ts";
import { CONCERT, GENERAL, insertConcert, setExpiry, VIP } from "./inventory.ts";
import { serve } from "./server.ts";

let db: Database;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(() => db("concerts").delete());
afterAll(() => db.destroy());

const start = () =>
  serve({
    reservations: createReservations({ db }),
    payments: createPayments({
      db,
      provider: createFakeProvider(),
      logger: pino({ level: "silent" }),
    }),
  });

test("GET /me/reservations lists the user's own reservations, newest first", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await hold(url, ANA, { seats: ["A10", "A2"], ...general(1) });
  await hold(url, BEN, general(1));
  const second = await hold(url, ANA, general(2));

  const mine = await listMine(url, ANA);

  expect(mine).toEqual([
    { ...second, serverNow: expect.any(String) },
    {
      id: first.id,
      status: "held",
      concert: { id: CONCERT, name: "Test", startsAt: first.concert.startsAt },
      expiresAt: first.expiresAt,
      serverNow: expect.any(String),
      items: [
        { tierId: VIP, tierName: "VIP", priceCents: 10_000, quantity: 2, seats: ["A2", "A10"] },
        { tierId: GENERAL, tierName: "General Admission", priceCents: 1_000, quantity: 1, seats: [] },
      ],
      totalCents: 21_000,
    },
  ]);
});

test("only the latest 50 are listed", async () => {
  await insertConcert(db);
  const url = await start();
  const ids: string[] = [];
  for (let i = 0; i < 51; i++) {
    const { id } = await hold(url, ANA, general(1));
    await read(await postCancel(url, ANA, id), 200);
    ids.push(id);
  }

  const listed = (await listMine(url, ANA)).map(({ id }) => id);

  expect(listed).toEqual(ids.slice(1).reverse());
});

test("confirmed reservations show the price paid, and others the current price", async () => {
  await insertConcert(db, { generalTickets: 10 });
  const url = await start();
  const paid = await hold(url, ANA, general(1));
  await read(await postConfirm(url, ANA, paid.id, { totalCents: 1_000 }), 200);
  const cancelled = await hold(url, ANA, general(2));
  await read(await postCancel(url, ANA, cancelled.id), 200);
  const expired = await hold(url, ANA, general(3));
  await hold(url, ANA, general(4));
  await setExpiry(db, expired.id, -1_000);

  await db("tiers").where({ id: GENERAL }).update({ price_cents: 1_500 });

  expect(await listMine(url, ANA)).toMatchObject([
    { status: "held", items: [{ priceCents: 1_500 }], totalCents: 6_000 },
    { status: "expired", items: [{ priceCents: 1_500 }], totalCents: 4_500 },
    { status: "cancelled", items: [{ priceCents: 1_500 }], totalCents: 3_000 },
    { status: "confirmed", items: [{ priceCents: 1_000 }], totalCents: 1_000 },
  ]);
});

test("cancelled and expired reservations show their seats after the tickets are resold", async () => {
  await insertConcert(db);
  const url = await start();
  const cancelled = await hold(url, ANA, { seats: ["A1", "A2"] });
  await read(await postCancel(url, ANA, cancelled.id), 200);
  const expired = await hold(url, ANA, { seats: ["A10"], ...general(4) });
  await setExpiry(db, expired.id, -1_000);
  const resold = await hold(url, BEN, { seats: ["A1", "A2", "A10"], ...general(4) });
  await read(await postConfirm(url, BEN, resold.id, { totalCents: 34_000 }), 200);

  expect(await listMine(url, ANA)).toMatchObject([
    {
      id: expired.id,
      status: "expired",
      items: [{ seats: ["A10"], quantity: 1 }, { seats: [], quantity: 4 }],
    },
    {
      id: cancelled.id,
      status: "cancelled",
      items: [{ seats: ["A1", "A2"], quantity: 2 }],
    },
  ]);
});

test("a user with no reservations gets an empty list", async () => {
  await insertConcert(db);
  const url = await start();
  await hold(url, BEN, general(1));

  expect(await listMine(url, ANA)).toEqual([]);
});
