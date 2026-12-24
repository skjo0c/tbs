import { randomUUID } from "node:crypto";
import type { ReservationResponse } from "@tbs/shared";
import type { Knex } from "knex";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createReservations } from "../src/reservations.ts";
import {
  ANA,
  availability,
  BEN,
  general,
  hold,
  listMine,
  postCancel,
  postHold,
  read,
  readRefusal,
} from "./client.ts";
import { breakable, createTestDatabase } from "./database.ts";
import { CONCERT, insertConcert } from "./inventory.ts";
import { serve } from "./server.ts";

let db: Database;
let key: string;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(async () => {
  key = randomUUID();
  await db("concerts").delete();
});
afterAll(() => db.destroy());

const start = (reservationsDb = db) =>
  serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
    reservations: createReservations({ db: reservationsDb }),
  });

const ONE_SEAT = { concertId: CONCERT, seats: ["A1"] };

test.each([
  ["no", {}],
  ["an empty", { "Idempotency-Key": "" }],
  ["an overlong", { "Idempotency-Key": "k".repeat(256) }],
])("a hold with %s Idempotency-Key is a 400 and holds nothing", async (_name, headers) => {
  await insertConcert(db);
  const url = await start();

  const response = await fetch(`${url}/reservations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": ANA, ...headers },
    body: JSON.stringify(ONE_SEAT),
  });

  expect(await read(response, 400)).toEqual({
    error: {
      code: "INVALID_REQUEST",
      message: expect.stringContaining("Idempotency-Key"),
    },
  });
  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
});

test("a repeated hold gets the first result and holds tickets once", async () => {
  await insertConcert(db);
  const url = await start();
  const request = { ...ONE_SEAT, ...general(2) };
  const first = await postHold(url, ANA, request, key);
  const firstBody = await first.text();

  const repeat = await postHold(url, ANA, request, key);

  expect(first.status).toBe(201);
  expect(repeat.status).toBe(201);
  expect(await repeat.text()).toBe(firstBody);
  expect(await availability(url)).toEqual({ VIP: 2, "General Admission": 2 });
  expect(await listMine(url, ANA)).toHaveLength(1);
});

test("a repeated hold gets the first 409 even once the tickets are free, and holds nothing", async () => {
  await insertConcert(db);
  const url = await start();
  const theirs = await hold(url, BEN, { seats: ["A1"] });
  const request = { concertId: CONCERT, seats: ["A1", "A2"], ...general(2) };
  const first = await postHold(url, ANA, request, key);
  const firstBody = await first.text();
  expect(first.status).toBe(409);
  expect(JSON.parse(firstBody)).toMatchObject({
    error: { code: "SEATS_UNAVAILABLE", details: { seats: ["A1"] } },
  });
  await read(await postCancel(url, BEN, theirs.id), 200);

  const repeat = await postHold(url, ANA, request, key);

  expect(repeat.status).toBe(409);
  expect(await repeat.text()).toBe(firstBody);
  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
  // The key is what repeats it: a new one gets the tickets.
  await read(await postHold(url, ANA, request), 201);
});

test("a key used for a different hold is a 422, and holds nothing more", async () => {
  await insertConcert(db);
  const url = await start();
  await read(await postHold(url, ANA, ONE_SEAT, key), 201);

  await readRefusal(
    await postHold(url, ANA, { concertId: CONCERT, seats: ["A2"] }, key),
    422,
    "IDEMPOTENCY_MISMATCH",
  );

  expect(await availability(url)).toEqual({ VIP: 2, "General Admission": 4 });
  // The key still repeats its own request.
  await read(await postHold(url, ANA, ONE_SEAT, key), 201);
});

const age = (hours: number) =>
  db("idempotency_keys")
    .where({ key })
    .update({ created_at: new Date(Date.now() - hours * 60 * 60_000) });

test("a key counts as unused after 24 hours, even for a different hold", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await read<ReservationResponse>(await postHold(url, ANA, ONE_SEAT, key), 201);

  await age(23.9);
  expect(await read(await postHold(url, ANA, ONE_SEAT, key), 201)).toEqual(first);

  await age(24.1);
  const request = { concertId: CONCERT, ...general(1) };
  const second = await read<ReservationResponse>(await postHold(url, ANA, request, key), 201);
  expect(second.id).not.toBe(first.id);
  // It is now the second hold's key, for another 24 hours.
  expect(await read(await postHold(url, ANA, request, key), 201)).toEqual(second);
});

test("two users can use the same key", async () => {
  await insertConcert(db);
  const url = await start();
  const ana = await read<ReservationResponse>(
    await postHold(url, ANA, { concertId: CONCERT, ...general(1) }, key),
    201,
  );

  const ben = await read<ReservationResponse>(await postHold(url, BEN, ONE_SEAT, key), 201);

  expect(ben.id).not.toBe(ana.id);
  expect(await listMine(url, BEN)).toMatchObject([{ id: ben.id }]);
});

test("parallel duplicates create one reservation and all get the same result", async () => {
  await insertConcert(db);
  const url = await start();
  const request = { ...ONE_SEAT, ...general(1) };

  const responses = await Promise.all(
    Array.from({ length: 20 }, () => postHold(url, ANA, request, key)),
  );

  expect(responses.map(({ status }) => status)).toEqual(Array(20).fill(201));
  const bodies = await Promise.all(responses.map((response) => response.text()));
  expect(new Set(bodies).size).toBe(1);
  expect(await listMine(url, ANA)).toHaveLength(1);
  expect(await availability(url)).toEqual({ VIP: 2, "General Admission": 3 });
});

test("a 400 or 404 is not stored, so the key can be used again", async () => {
  const url = await start();
  await read(await postHold(url, ANA, ONE_SEAT, key), 404);
  await insertConcert(db, { vipSeats: ["A2"] });
  await read(await postHold(url, ANA, ONE_SEAT, key), 400);
  await db("tickets").where({ seat_label: "A2" }).update({ seat_label: "A1" });

  await read(await postHold(url, ANA, ONE_SEAT, key), 201);
});

test("a hold that fails with a 500 is not stored, and a repeat makes it", async () => {
  await insertConcert(db);
  const { broken, breakableDb } = breakable(db);
  const url = await start(breakableDb);
  const { transaction } = broken;
  broken.transaction = ((work: (trx: Knex.Transaction) => Promise<unknown>) =>
    db.transaction(async (trx) => {
      await work(trx);
      throw new Error("The connection was lost before the commit");
    })) as unknown as Database["transaction"];
  await read(await postHold(url, ANA, ONE_SEAT, key), 500);
  expect(await availability(url)).toMatchObject({ VIP: 3 });
  broken.transaction = transaction;

  await read(await postHold(url, ANA, ONE_SEAT, key), 201);
});

test("a repeat finds the hold whose answer was lost after it was made", async () => {
  await insertConcert(db);
  const { broken, breakableDb } = breakable(db);
  const url = await start(breakableDb);
  const { transaction } = broken;
  broken.transaction = (async (work: (trx: Knex.Transaction) => Promise<unknown>) => {
    await db.transaction(work);
    throw new Error("The reply to the commit was lost");
  }) as unknown as Database["transaction"];
  await read(await postHold(url, ANA, ONE_SEAT, key), 500);
  broken.transaction = transaction;

  const { id } = await read<ReservationResponse>(await postHold(url, ANA, ONE_SEAT, key), 201);

  expect(await listMine(url, ANA)).toMatchObject([{ id }]);
});
