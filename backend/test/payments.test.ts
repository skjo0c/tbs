import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConfirmRequest, ErrorResponse, ReservationResponse } from "@tbs/shared";
import type { Knex } from "knex";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createSimulatedProvider, type PaymentProvider } from "../src/payment-provider.ts";
import { createPayments } from "../src/payments.ts";
import { createReservations } from "../src/reservations.ts";
import {
  ANA,
  availability,
  BEN,
  general,
  getReservation,
  getStatus,
  hold,
  PAY_VIP,
  postConfirm,
  postHold,
  read,
  readRefusal,
} from "./client.ts";
import { createTestDatabase } from "./database.ts";
import { createFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { CONCERT, GENERAL, insertConcert, setExpiry, VIP } from "./inventory.ts";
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

interface Options {
  provider?: PaymentProvider;
  timeoutMs?: number;
  /** Used for payments only. */
  paymentsDb?: Database;
}

const start = (options: Options = {}) =>
  serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
    reservations: createReservations({ db }),
    payments: createPayments({
      db: options.paymentsDb ?? db,
      provider: options.provider ?? provider,
      logger: pino({ level: "silent" }),
      timeoutMs: options.timeoutMs,
    }),
  });

const setPrice = (tierId: string, price_cents: number) =>
  db("tiers").where({ id: tierId }).update({ price_cents });

/** Pays, and checks that it is refused with this status and code. */
const refused = async (
  url: string,
  userId: string,
  id: string,
  body: ConfirmRequest,
  status: number,
  code: string,
) => readRefusal(await postConfirm(url, userId, id, body), status, code);

const attemptStates = async () =>
  (await db("payment_attempts").select("state").orderBy("created_at")).map(
    ({ state }) => state as string,
  );

test("paying for a hold makes its tickets the user's", async () => {
  await insertConcert(db);
  const url = await start();
  const held = await hold(url, ANA, { seats: ["A1", "A2"], ...general(3) });

  const confirmed = await read<ReservationResponse>(
    await postConfirm(url, ANA, held.id, { totalCents: 23_000 }),
    200,
  );

  expect(confirmed).toEqual({
    ...held,
    status: "confirmed",
    serverNow: expect.any(String),
  });
  expect(provider.charges).toMatchObject([{ amountCents: 23_000 }]);
  expect(provider.refunds).toEqual([]);
  // Sold for good, even once the hold's time has passed.
  await setExpiry(db, held.id, -1_000);
  expect(await availability(url)).toEqual({ VIP: 1, "General Admission": 1 });
  await read(await postHold(url, BEN, { concertId: CONCERT, seats: ["A1"] }), 409);
  expect(await getStatus(url, ANA, held.id)).toBe("confirmed");
});

test("a declined payment keeps the hold, which can be paid again", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  await refused(url, ANA, id, { ...PAY_VIP, outcome: "decline" }, 402, "PAYMENT_DECLINED");

  expect(await getStatus(url, ANA, id)).toBe("held");
  expect(provider.refunds).toEqual([]);
  await read(await postConfirm(url, ANA, id, { ...PAY_VIP, outcome: "success" }), 200);
  const [first, second] = provider.charges;
  expect(first!.attemptId).not.toBe(second!.attemptId);
});

test("a total that is not the current price charges nothing and keeps the hold", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"], ...general(2) });
  await setPrice(GENERAL, 1_500);

  const error = await refused(url, ANA, id, { totalCents: 12_000 }, 409, "PRICE_CHANGED");

  expect(error.details).toEqual({ totalCents: 13_000 });
  expect(provider.charges).toEqual([]);
  expect(await getStatus(url, ANA, id)).toBe("held");
  await read(await postConfirm(url, ANA, id, { totalCents: 13_000 }), 200);
});

test("the price paid is the price when the payment began, whatever changes later", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"], ...general(2) });
  const { started, resume } = provider.pause();
  const response = postConfirm(url, ANA, id, { totalCents: 12_000 });
  await started;
  await setPrice(VIP, 500);
  resume();

  const paid = {
    status: "confirmed",
    items: [{ tierId: VIP, priceCents: 10_000 }, { tierId: GENERAL, priceCents: 1_000 }],
    totalCents: 12_000,
  };
  expect(await read(await response, 200)).toMatchObject(paid);
  await setPrice(GENERAL, 9_000);
  expect(await read(await getReservation(url, ANA, id), 200)).toMatchObject(paid);
});

test("a second confirm during a payment is refused", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const first = postConfirm(url, ANA, id, PAY_VIP);
  await started;

  await refused(url, ANA, id, PAY_VIP, 409, "PAYMENT_IN_PROGRESS");
  resume();

  await read(await first, 200);
  expect(provider.charges).toHaveLength(1);
});

test("parallel confirms produce one charge", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  // Slower than the others take to be refused.
  provider.onCharge = () => sleep(300);

  // All of them queue behind this lock, so that they start at the same moment.
  // Returned in an object, so that the transaction does not wait for them.
  const { sent } = await db.transaction(async (trx) => {
    await trx("reservations").where({ id }).forUpdate();
    const sent = Array.from({ length: 8 }, () => postConfirm(url, ANA, id, PAY_VIP));
    await sleep(200);
    return { sent };
  });

  const statuses = (await Promise.all(sent)).map(({ status }) => status);
  expect(statuses.sort()).toEqual([200, ...Array(7).fill(409)]);
  expect(provider.charges).toHaveLength(1);
  expect(provider.refunds).toEqual([]);
});

test("a confirmed reservation cannot be paid again", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);

  await refused(url, ANA, id, PAY_VIP, 409, "ALREADY_CONFIRMED");

  expect(provider.charges).toHaveLength(1);
});

test("an expired reservation cannot be paid", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await setExpiry(db, id, -1_000);

  await refused(url, ANA, id, PAY_VIP, 409, "HOLD_EXPIRED");

  expect(provider.charges).toEqual([]);
});

test("another user's hold cannot be paid", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  await refused(url, BEN, id, PAY_VIP, 404, "RESERVATION_NOT_FOUND");

  expect(provider.charges).toEqual([]);
});

test.each<[string, unknown]>([
  ["no total", {}],
  ["a fractional total", { totalCents: 1.5 }],
  ["an unknown outcome", { totalCents: 10_000, outcome: "maybe" }],
])("a confirm with %s is a 400", async (_name, body) => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  await refused(url, ANA, id, body as ConfirmRequest, 400, "INVALID_REQUEST");

  expect(provider.charges).toEqual([]);
});

test("a hold made before the concert started can still be paid for", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await db("concerts")
    .where({ id: CONCERT })
    .update({ starts_at: new Date(Date.now() - 1_000) });

  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
});

test("a hold that expires during the payment is refunded, and its reclaimed tickets sold once", async () => {
  await insertConcert(db);
  const url = await start();
  const first = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const response = postConfirm(url, ANA, first.id, PAY_VIP);
  await started;
  await setExpiry(db, first.id, -1_000);
  const second = await hold(url, BEN, { seats: ["A1"] });
  resume();

  const { error } = await read<ErrorResponse>(await response, 409);

  expect(error.code).toBe("HOLD_EXPIRED");
  expect(error.message).toContain("refunded");
  expect(provider.refunds).toEqual([provider.charges[0]!.attemptId]);
  expect(await attemptStates()).toEqual(["refunded"]);
  expect(await getStatus(url, ANA, first.id)).toBe("expired");
  await read(await postConfirm(url, BEN, second.id, PAY_VIP), 200);
  expect(provider.refunds).toHaveLength(1);
});

test("a hold that expires while its payment waits to settle is not confirmed", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const response = postConfirm(url, ANA, id, PAY_VIP);
  await started;

  await db.transaction(async (trx) => {
    await trx("tickets").where({ reservation_id: id }).forUpdate();
    await setExpiry(db, id, 300);
    resume();
    await sleep(500);
  });

  expect((await read<ErrorResponse>(await response, 409)).error.code).toBe("HOLD_EXPIRED");
  expect(provider.refunds).toHaveLength(1);
});

test("payments settling just as their holds expire never sell a seat twice", async () => {
  const seats = Array.from({ length: 40 }, (_, n) => `A${n + 1}`);
  await insertConcert(db, { vipSeats: seats, generalTickets: 0 });
  const url = await start();
  // A user for each seat, because of the limit on tickets for one user.
  const users = seats.map(() => randomUUID());
  const holds = await Promise.all(
    seats.map((seat, n) => hold(url, users[n]!, { seats: [seat] })),
  );
  // Each hold runs out at a slightly different moment around the settling.
  provider.onCharge = () => sleep(200);
  await Promise.all(holds.map(({ id }, n) => setExpiry(db, id, 150 + n * 40)));

  const reclaim = async (seat: string) => {
    for (;;) {
      const response = await postHold(url, randomUUID(), { concertId: CONCERT, seats: [seat] });
      if (response.status === 201) return true;
      const listed = await db("tickets").where({ seat_label: seat, status: "sold" }).first();
      if (listed) return false;
      await sleep(5);
    }
  };
  const [paid, reclaimed] = await Promise.all([
    Promise.all(holds.map(({ id }, n) => postConfirm(url, users[n]!, id, PAY_VIP))),
    Promise.all(seats.map(reclaim)),
  ]);

  const confirmed = paid.map(({ status }) => status === 200);
  // Neither side won every seat, or there was no race.
  expect(new Set(confirmed)).toEqual(new Set([true, false]));
  expect(reclaimed).toEqual(confirmed.map((won) => !won));
  // Every charge either bought its seat or was returned.
  expect(provider.charges.length - provider.refunds.length).toBe(
    confirmed.filter(Boolean).length,
  );
});

test("a provider that does not answer leaves a refund due and the hold payable", async () => {
  await insertConcert(db);
  const url = await start({ timeoutMs: 50 });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = () => new Promise(() => {});

  await refused(url, ANA, id, PAY_VIP, 504, "PAYMENT_TIMEOUT");

  expect(await attemptStates()).toEqual(["refund_due"]);
  expect(await getStatus(url, ANA, id)).toBe("held");
  provider.onCharge = async () => {};
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
  expect(await attemptStates()).toEqual(["refund_due", "succeeded"]);
});

test("a provider that fails leaves a refund due and the hold payable", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = () => Promise.reject(new Error("The provider is down"));

  await refused(url, ANA, id, PAY_VIP, 500, "INTERNAL_ERROR");

  expect(await attemptStates()).toEqual(["refund_due"]);
  provider.onCharge = async () => {};
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
});

test("a refund that fails stays due, and the user still learns that the hold expired", async () => {
  await insertConcert(db);
  const url = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = async () => void (await setExpiry(db, id, -1_000));
  provider.onRefund = () => Promise.reject(new Error("The provider is down"));

  await refused(url, ANA, id, PAY_VIP, 409, "HOLD_EXPIRED");

  expect(await attemptStates()).toEqual(["refund_due"]);
});

/**
 * Its `transaction` can be replaced, to fail as a broken connection would. When
 * that is done during the charge, the next transaction is the one that settles.
 */
function breakable() {
  const broken = { transaction: db.transaction.bind(db) as Database["transaction"] };
  const paymentsDb = new Proxy(db, {
    get: (target, key) =>
      key === "transaction" ? broken.transaction : Reflect.get(target, key),
  });
  return { broken, paymentsDb };
}

test.each([
  ["has worked", 0],
  ["is still under way", 200],
])("a payment whose settling commit %s but lost its reply is confirmed", async (_name, delay) => {
  await insertConcert(db);
  const { broken, paymentsDb } = breakable();
  const url = await start({ paymentsDb });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = async () => {
    broken.transaction = (async (work: (trx: Knex.Transaction) => Promise<unknown>) => {
      const ready = Promise.withResolvers<void>();
      const committed = db.transaction(async (trx) => {
        await work(trx);
        ready.resolve();
        await sleep(delay);
      });
      await (delay === 0 ? committed : ready.promise);
      throw new Error("The connection was lost");
    }) as unknown as Database["transaction"];
  };

  const confirmed = await read<ReservationResponse>(await postConfirm(url, ANA, id, PAY_VIP), 200);

  expect(confirmed.status).toBe("confirmed");
  expect(provider.refunds).toEqual([]);
});

test("confirmed tickets count towards the limit, even once the hold's time has passed", async () => {
  await insertConcert(db, { generalTickets: 20 });
  const url = await start();
  const { id } = await hold(url, ANA, general(9));
  await read(await postConfirm(url, ANA, id, { totalCents: 9_000 }), 200);
  await setExpiry(db, id, -1_000);

  const error = await readRefusal(
    await postHold(url, ANA, { concertId: CONCERT, ...general(2) }),
    409,
    "LIMIT_EXCEEDED",
  );

  expect(error.details).toEqual({ limit: 10, alreadyHas: 9 });
});

test("a payment settling as its hold expires cannot let another hold exceed the limit", async () => {
  await insertConcert(db, { generalTickets: 20 });
  const { broken, paymentsDb } = breakable();
  const url = await start({ paymentsDb });
  const { id } = await hold(url, ANA, general(10));
  const settled = Promise.withResolvers<void>();
  const expired = Promise.withResolvers<void>();
  provider.onCharge = async () => {
    // Settles while the hold is live, but commits only after it has expired.
    broken.transaction = ((work: (trx: Knex.Transaction) => Promise<unknown>) =>
      db.transaction(async (trx) => {
        await setExpiry(db, id, 300);
        const result = await work(trx);
        settled.resolve();
        await expired.promise;
        await sleep(200);
        return result;
      })) as unknown as Database["transaction"];
  };

  const payment = postConfirm(url, ANA, id, { totalCents: 10_000 });
  await settled.promise;
  await sleep(350);
  const parallel = postHold(url, ANA, { concertId: CONCERT, ...general(1) });
  expired.resolve();

  await read(await payment, 200);
  const error = await readRefusal(await parallel, 409, "LIMIT_EXCEEDED");
  expect(error.details).toEqual({ limit: 10, alreadyHas: 10 });
});

test("a payment that could not be settled is refunded, and the hold stays payable", async () => {
  await insertConcert(db);
  const { broken, paymentsDb } = breakable();
  const url = await start({ paymentsDb });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = async () => {
    broken.transaction = (async () => {
      throw new Error("The connection was lost");
    }) as unknown as Database["transaction"];
  };

  await refused(url, ANA, id, PAY_VIP, 500, "INTERNAL_ERROR");

  expect(provider.refunds).toEqual([provider.charges[0]!.attemptId]);
  broken.transaction = db.transaction.bind(db) as Database["transaction"];
  provider.onCharge = async () => {};
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
});

test("the simulated provider takes 200 to 400 ms and follows a chosen outcome", async () => {
  await insertConcert(db);
  const url = await start({ provider: createSimulatedProvider({ declineRate: 1 }) });
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  const began = performance.now();
  await refused(url, ANA, id, PAY_VIP, 402, "PAYMENT_DECLINED");
  const took = performance.now() - began;

  // Timers can be a millisecond early, and the rest of the request takes time.
  expect(took).toBeGreaterThan(195);
  expect(took).toBeLessThan(600);
  await read(await postConfirm(url, ANA, id, { ...PAY_VIP, outcome: "success" }), 200);
});

test("the simulated provider declines only when told to if its rate is 0", async () => {
  await insertConcert(db);
  const url = await start({ provider: createSimulatedProvider({ declineRate: 0 }) });
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  await refused(url, ANA, id, { ...PAY_VIP, outcome: "decline" }, 402, "PAYMENT_DECLINED");
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
});
