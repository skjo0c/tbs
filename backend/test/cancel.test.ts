import { setTimeout as sleep } from "node:timers/promises";
import type { ErrorResponse, ReservationResponse } from "@tbs/shared";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createPayments } from "../src/payments.ts";
import { createReservations } from "../src/reservations.ts";
import {
  ANA,
  availability,
  BEN,
  general,
  getReservation,
  hold,
  postCancel,
  postConfirm,
  postHold,
  read,
} from "./client.ts";
import { createTestDatabase } from "./database.ts";
import { createFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { CONCERT, insertConcert } from "./inventory.ts";
import { serve } from "./server.ts";

let db: Database;
let provider: FakeProvider;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(async () => {
  provider = createFakeProvider();
  await db("concerts").delete();
});
afterAll(() => db.destroy());

const start = () =>
  serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
    reservations: createReservations({ db }),
    payments: createPayments({ db, provider, logger: pino({ level: "silent" }) }),
  });

const setExpiry = (id: string, msFromNow: number) =>
  db("reservations")
    .where({ id })
    .update({ expires_at: new Date(Date.now() + msFromNow) });

const getStatus = async (url: string, userId: string, id: string) =>
  (await read<ReservationResponse>(await getReservation(url, userId, id), 200)).status;

/** Pays for one VIP seat. */
const PAY_VIP = { totalCents: 10_000 };

/** Checks that a request was refused with this status and code. */
async function refused(response: Promise<Response>, status: number, code: string) {
  const { error } = await read<ErrorResponse>(await response, status);
  expect(error.code).toBe(code);
  return error;
}

test("cancelling a hold puts its tickets back on sale at once", async () => {
  await insertConcert(db);
  const url = await start();
  const held = await hold(url, ANA, { seats: ["A1", "A2"], ...general(3) });

  const cancelled = await read<ReservationResponse>(await postCancel(url, ANA, held.id), 200);

  expect(cancelled).toEqual({ ...held, status: "cancelled", serverNow: expect.any(String) });
  expect(await availability(url)).toEqual({ VIP: 3, "General Admission": 4 });
  await hold(url, BEN, { seats: ["A1", "A2"], ...general(4) });
  // It still says what was chosen, though the tickets are now someone else's.
  expect(await read(await getReservation(url, ANA, held.id), 200)).toMatchObject({
    status: "cancelled",
    items: held.items,
  });
});

test("a confirmed reservation cannot be cancelled", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);

  const { message } = await refused(postCancel(url, ANA, id), 409, "ALREADY_CONFIRMED");

  expect(message).toContain("cannot be cancelled");
  expect(await getStatus(url, ANA, id)).toBe("confirmed");
  expect(await availability(url)).toMatchObject({ VIP: 2 });
  expect(provider.refunds).toEqual([]);
});

test("cancelling again is refused, and leaves the tickets' next hold alone", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await hold(url, ANA, { seats: ["A1"] });
  await read(await postCancel(url, ANA, first.id), 200);
  const second = await hold(url, BEN, { seats: ["A1"] });

  await refused(postCancel(url, ANA, first.id), 409, "RESERVATION_CANCELLED");

  expect(await getStatus(url, BEN, second.id)).toBe("held");
  expect(await availability(url)).toMatchObject({ VIP: 2 });
});

test("an expired hold cannot be cancelled", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await setExpiry(id, -1_000);

  await refused(postCancel(url, ANA, id), 409, "HOLD_EXPIRED");

  expect(await getStatus(url, ANA, id)).toBe("expired");
});

test("a hold that expires while its cancel waits for the tickets is not cancelled", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  // Returned in an object, so that the transaction does not wait for it.
  const { response } = await db.transaction(async (trx) => {
    await trx("tickets").where({ reservation_id: id }).forUpdate();
    await setExpiry(id, 300);
    const response = postCancel(url, ANA, id);
    await sleep(500);
    return { response };
  });

  await refused(response, 409, "HOLD_EXPIRED");
});

test("another user's hold cannot be cancelled", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  await refused(postCancel(url, BEN, id), 404, "RESERVATION_NOT_FOUND");

  expect(await getStatus(url, ANA, id)).toBe("held");
  expect(await availability(url)).toMatchObject({ VIP: 2 });
});

test("a cancelled reservation cannot be paid for", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await read(await postCancel(url, ANA, id), 200);

  await refused(postConfirm(url, ANA, id, PAY_VIP), 409, "RESERVATION_CANCELLED");

  expect(provider.charges).toEqual([]);
});

test("cancelling during a payment frees the tickets at once and refunds the charge", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const payment = postConfirm(url, ANA, first.id, PAY_VIP);
  await started;

  await read(await postCancel(url, ANA, first.id), 200);
  // Before the payment has ended.
  const second = await hold(url, BEN, { seats: ["A1"] });
  resume();

  const { message } = await refused(payment, 409, "RESERVATION_CANCELLED");
  expect(message).toContain("refunded");
  expect(provider.refunds).toEqual([provider.charges[0]!.attemptId]);
  expect(await getStatus(url, ANA, first.id)).toBe("cancelled");
  await read(await postConfirm(url, BEN, second.id, PAY_VIP), 200);
  expect(provider.refunds).toHaveLength(1);
});

test("a parallel cancel and confirm have one winner", async () => {
  const seats = Array.from({ length: 40 }, (_, n) => `A${n + 1}`);
  await insertConcert(db, { vipSeats: seats, generalTickets: 0 });
  const url = await start();
  const holds = await Promise.all(seats.map((seat) => hold(url, ANA, { seats: [seat] })));
  provider.onCharge = () => sleep(200);

  // Each cancel comes at a slightly different moment around the settling.
  const [paid, cancelled] = await Promise.all([
    Promise.all(holds.map(({ id }) => postConfirm(url, ANA, id, PAY_VIP))),
    Promise.all(
      holds.map(async ({ id }, n) => {
        await sleep(100 + n * 10);
        return postCancel(url, ANA, id);
      }),
    ),
  ]);

  const confirmed = paid.map(({ status }) => status === 200);
  // Neither side won every time, or there was no race.
  expect(new Set(confirmed)).toEqual(new Set([true, false]));
  for (const [n, { id }] of holds.entries()) {
    const won = confirmed[n];
    const [loser, code] = won
      ? [cancelled[n]!, "ALREADY_CONFIRMED"]
      : [paid[n]!, "RESERVATION_CANCELLED"];
    expect(cancelled[n]!.status).toBe(won ? 409 : 200);
    await refused(Promise.resolve(loser), 409, code);
    expect(await getStatus(url, ANA, id)).toBe(won ? "confirmed" : "cancelled");
    // A confirmed seat is sold, and a cancelled one is on sale.
    const next = await postHold(url, BEN, { concertId: CONCERT, seats: [seats[n]!] });
    expect(next.status).toBe(won ? 409 : 201);
  }
  // Every charge either bought its seat or was returned.
  expect(provider.charges.length - provider.refunds.length).toBe(
    confirmed.filter(Boolean).length,
  );
});
