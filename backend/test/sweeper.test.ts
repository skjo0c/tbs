import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Knex } from "knex";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { createConcerts } from "../src/concerts.ts";
import type { Database } from "../src/db/database.ts";
import { createPayments } from "../src/payments.ts";
import { createReservations } from "../src/reservations.ts";
import { createSweeper } from "../src/sweeper.ts";
import {
  ANA,
  availability,
  BEN,
  general,
  getStatus,
  hold,
  holdOnePerUser,
  PAY_VIP,
  postConfirm,
  read,
  readRefusal,
} from "./client.ts";
import { breakable, createTestDatabase } from "./database.ts";
import { createFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { insertConcert, setExpiry } from "./inventory.ts";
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
  timeoutMs?: number;
  intervalMs?: number;
  /** Used for payments only. */
  paymentsDb?: Database;
  /** Used for the sweeper only. */
  sweeperDb?: Database;
}

/** An app and a sweeper as they run together, and what they logged as errors. */
async function start(options: Options = {}) {
  const errors: Record<string, unknown>[] = [];
  const logger = pino(
    { level: "error" },
    { write: (line) => void errors.push(JSON.parse(line)) },
  );
  const payments = createPayments({
    db: options.paymentsDb ?? db,
    provider,
    logger,
    timeoutMs: options.timeoutMs,
  });
  const url = await serve({
    concerts: createConcerts({ db, availabilityCacheMs: 0 }),
    reservations: createReservations({ db }),
    payments,
  });
  const sweeper = createSweeper({
    db: options.sweeperDb ?? db,
    payments,
    logger,
    intervalMs: options.intervalMs,
  });
  return { url, sweeper, errors };
}

/**
 * What the database says. The API reports an expired hold the same way whether
 * or not it has been swept, so it cannot show that the sweeper did anything.
 */
const stored = async (id: string) => {
  const { status } = await db("reservations").select("status").where({ id }).first();
  const tickets = await db("tickets").select("status").where({ reservation_id: id });
  return { status, tickets: tickets.map((ticket) => ticket.status as string) };
};

test("an expired hold is marked expired and its tickets freed, and a live one is left alone", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const old = await hold(url, ANA, { seats: ["A1"], ...general(2) });
  const live = await hold(url, BEN, { seats: ["A2"] });
  await setExpiry(db, old.id, -1_000);

  await sweeper.runOnce();

  expect(await stored(old.id)).toEqual({ status: "expired", tickets: [] });
  expect(await stored(live.id)).toEqual({ status: "held", tickets: ["held"] });
  expect(await getStatus(url, ANA, old.id)).toBe("expired");
  expect(await availability(url)).toEqual({ VIP: 2, "General Admission": 4 });
});

test("a hold whose tickets were claimed by someone else is marked expired without touching theirs", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const first = await hold(url, ANA, { seats: ["A1"] });
  await setExpiry(db, first.id, -1_000);
  const second = await hold(url, BEN, { seats: ["A1"] });

  await sweeper.runOnce();

  expect(await stored(first.id)).toEqual({ status: "expired", tickets: [] });
  expect(await stored(second.id)).toEqual({ status: "held", tickets: ["held"] });
});

/**
 * Pays for Ana's hold and settles it in time, but leaves that uncommitted until
 * `commit` is called. Returns once the hold's time has passed.
 */
async function settleAsItExpires(
  url: string,
  id: string,
  totalCents: number,
  broken: ReturnType<typeof breakable>["broken"],
) {
  const settled = Promise.withResolvers<void>();
  const { promise: committing, resolve: commit } = Promise.withResolvers<void>();
  provider.onCharge = async () => {
    broken.transaction = ((work: (trx: Knex.Transaction) => Promise<unknown>) =>
      db.transaction(async (trx) => {
        const result = await work(trx);
        settled.resolve();
        await committing;
        return result;
      })) as unknown as Database["transaction"];
  };
  await setExpiry(db, id, 500);
  const payment = postConfirm(url, ANA, id, { totalCents });
  await settled.promise;
  await sleep(600);
  // Wrapped, so that awaiting this does not wait for the payment.
  return { payment, commit };
}

test("tickets sold just after the sweeper found their hold expired are not freed", async () => {
  await insertConcert(db);
  const payments = breakable(db);
  const sweeping = breakable(db);
  const { url, sweeper, errors } = await start({
    paymentsDb: payments.breakableDb,
    sweeperDb: sweeping.breakableDb,
  });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { payment, commit } = await settleAsItExpires(url, id, 10_000, payments.broken);
  let paid: Response | undefined;
  // Runs between the sweeper finding the hold and looking at its tickets.
  sweeping.broken.transaction = (async (
    work: (trx: Knex.Transaction) => Promise<unknown>,
  ) => {
    commit();
    paid = await payment;
    return db.transaction(work);
  }) as unknown as Database["transaction"];

  await sweeper.runOnce();

  expect(paid?.status).toBe(200);
  expect(await stored(id)).toEqual({ status: "confirmed", tickets: ["sold"] });
  expect(errors).toEqual([]);
});

test("tickets being sold as their hold expires are neither waited for nor freed", async () => {
  await insertConcert(db);
  const { broken, breakableDb } = breakable(db);
  const { url, sweeper } = await start({ paymentsDb: breakableDb });
  const { id } = await hold(url, ANA, { seats: ["A1", "A2"] });
  const { payment, commit } = await settleAsItExpires(url, id, 20_000, broken);

  await sweeper.runOnce();
  expect(await stored(id)).toEqual({ status: "held", tickets: ["held", "held"] });
  commit();

  await read(await payment, 200);
  await sweeper.runOnce();
  expect(await stored(id)).toEqual({ status: "confirmed", tickets: ["sold", "sold"] });
});

test("sweeping while payments settle never frees a sold ticket and never deadlocks", async () => {
  const buyers = 30;
  await insertConcert(db, { vipSeats: [], generalTickets: buyers * 10 });
  const { url, sweeper, errors } = await start();
  const holds = await Promise.all(
    Array.from({ length: buyers }, async () => {
      const userId = randomUUID();
      return { userId, id: (await hold(url, userId, general(10))).id };
    }),
  );
  // Each hold runs out at a slightly different moment around the settling.
  provider.onCharge = () => sleep(200);
  await Promise.all(holds.map(({ id }, n) => setExpiry(db, id, 150 + n * 40)));

  let paying = true;
  const sweep = async () => {
    while (paying) await sweeper.runOnce();
  };
  const sweeping = [sweep(), sweep()];
  const paid = await Promise.all(
    holds.map(({ id, userId }) => postConfirm(url, userId, id, { totalCents: 10_000 })),
  );
  paying = false;
  await Promise.all(sweeping);
  await sleep(150 + buyers * 40);
  await sweeper.runOnce();

  const statuses = paid.map(({ status }) => status);
  // Neither side won every time, or there was no race. A deadlock would be a 500.
  expect(new Set(statuses)).toEqual(new Set([200, 409]));
  expect(errors).toEqual([]);
  expect(await Promise.all(holds.map(({ id }) => stored(id)))).toEqual(
    statuses.map((status) =>
      status === 200
        ? { status: "confirmed", tickets: Array(10).fill("sold") }
        : { status: "expired", tickets: [] },
    ),
  );
});

const attemptStates = async (reservationId: string) =>
  (
    await db("payment_attempts")
      .select("state")
      .where({ reservation_id: reservationId })
      .orderBy("created_at")
  ).map(({ state }) => state as string);

/** Makes a hold's payments look as if they began this long ago. */
const setAttemptAge = (reservationId: string, seconds: number) =>
  db("payment_attempts")
    .where({ reservation_id: reservationId })
    .update({ created_at: new Date(Date.now() - seconds * 1_000) });

test("idempotency keys older than 24 hours are deleted, and newer ones kept", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const paidWith = async (userId: string, seat: string, hoursAgo: number) => {
    const key = randomUUID();
    const { id } = await hold(url, userId, { seats: [seat] });
    await read(await postConfirm(url, userId, id, PAY_VIP, key), 200);
    await db("idempotency_keys")
      .where({ key })
      .update({ created_at: new Date(Date.now() - hoursAgo * 60 * 60_000) });
    return key;
  };
  const old = await paidWith(ANA, "A1", 24.1);
  const recent = await paidWith(BEN, "A2", 23.9);

  await sweeper.runOnce();

  // An old key counts as unused either way, so only the database can show this.
  const left = await db("idempotency_keys").whereIn("key", [old, recent]).pluck("key");
  expect(left).toEqual([recent]);
});

/** Leaves an attempt as a crash would, with nothing left to finish it. */
async function crashDuringPayment(reservationId: string) {
  const [attempt] = await db("payment_attempts")
    .insert({ reservation_id: reservationId, amount_cents: 10_000, unit_prices: {} })
    .returning<{ id: string }[]>("id");
  await setAttemptAge(reservationId, 61);
  return attempt!.id;
}

test("a payment interrupted after its charge is refunded, and the hold can be paid again", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const abandoned = await crashDuringPayment(id);
  await provider.charge({ attemptId: abandoned, amountCents: 10_000 });
  await readRefusal(await postConfirm(url, ANA, id, PAY_VIP), 409, "PAYMENT_IN_PROGRESS");

  await sweeper.runOnce();

  expect(provider.kept).toEqual(new Set());
  expect(await attemptStates(id)).toEqual(["refunded"]);
  expect(await getStatus(url, ANA, id)).toBe("held");
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
  expect(provider.kept.size).toBe(1);
  expect(provider.kept).not.toContain(abandoned);
});

test("a payment interrupted before its charge is refunded harmlessly", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await crashDuringPayment(id);

  await sweeper.runOnce();
  await sweeper.runOnce();

  expect(await attemptStates(id)).toEqual(["refunded"]);
  expect(provider.refunds).toHaveLength(1);
});

test("a payment that began under 60 seconds ago is left to finish", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const payment = postConfirm(url, ANA, id, PAY_VIP);
  await started;
  await setAttemptAge(id, 55);

  await sweeper.runOnce();
  resume();

  await read(await payment, 200);
  expect(provider.refunds).toEqual([]);
});

test("a payment that settles after it was abandoned is refunded, not confirmed", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const payment = postConfirm(url, ANA, id, PAY_VIP);
  await started;
  await setAttemptAge(id, 61);

  await sweeper.runOnce();
  resume();

  const error = await readRefusal(await payment, 504, "PAYMENT_TIMEOUT");
  expect(error.message).toContain("refunded");
  expect(provider.kept).toEqual(new Set());
  expect(await stored(id)).toEqual({ status: "held", tickets: ["held"] });
});

test("an abandoned payment that settles after the hold was paid again is refunded, and says so", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const abandoned = postConfirm(url, ANA, id, PAY_VIP);
  await started;
  await setAttemptAge(id, 61);
  await sweeper.runOnce();
  provider.onCharge = async () => {};
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
  resume();

  const error = await readRefusal(await abandoned, 409, "ALREADY_CONFIRMED");

  expect(error.message).toContain("refunded");
  expect(await getStatus(url, ANA, id)).toBe("confirmed");
  expect(provider.kept).toEqual(new Set([provider.charges[1]!.attemptId]));
});

test("a charge that arrives after its timeout and refund is voided", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start({ timeoutMs: 50 });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { resume } = provider.pause();
  await readRefusal(await postConfirm(url, ANA, id, PAY_VIP), 504, "PAYMENT_TIMEOUT");

  await sweeper.runOnce();
  resume();
  await sleep(20);

  expect(await attemptStates(id)).toEqual(["refunded"]);
  expect(provider.kept).toEqual(new Set());
});

test("a refund that fails is logged and retried until it succeeds, without stopping the others", async () => {
  await insertConcert(db);
  const { url, sweeper, errors } = await start();
  const bad = await hold(url, ANA, { seats: ["A1"] });
  const good = await hold(url, BEN, { seats: ["A2"] });
  const failing = await crashDuringPayment(bad.id);
  await crashDuringPayment(good.id);
  provider.onRefund = async (attemptId) => {
    if (attemptId === failing) throw new Error("The provider is down");
  };

  await sweeper.runOnce();
  await sweeper.runOnce();

  expect(await attemptStates(good.id)).toEqual(["refunded"]);
  expect(await attemptStates(bad.id)).toEqual(["refund_due"]);
  expect(errors).toHaveLength(2);
  expect(errors[0]).toMatchObject({
    attemptId: failing,
    err: { message: "The provider is down" },
  });
  provider.onRefund = async () => {};
  await sweeper.runOnce();
  expect(await attemptStates(bad.id)).toEqual(["refunded"]);
});

test("two sweepers at once tidy everything without failing", async () => {
  const seats = Array.from({ length: 30 }, (_, n) => `A${n + 1}`);
  await insertConcert(db, { vipSeats: seats });
  const { url, sweeper, errors } = await start();
  const other = await start();
  const holds = await holdOnePerUser(url, seats);
  for (const { id } of holds) {
    await provider.charge({ attemptId: await crashDuringPayment(id), amountCents: 10_000 });
  }
  await Promise.all(holds.map(({ id }) => setExpiry(db, id, -1_000)));

  await Promise.all([sweeper.runOnce(), other.sweeper.runOnce()]);

  for (const { id } of holds) {
    expect(await stored(id)).toEqual({ status: "expired", tickets: [] });
    expect(await attemptStates(id)).toEqual(["refunded"]);
  }
  expect(provider.kept).toEqual(new Set());
  expect([...errors, ...other.errors]).toEqual([]);
});

test("a hold that fails to be tidied is logged and doesn't stop the rest", async () => {
  await insertConcert(db);
  const { broken, breakableDb } = breakable(db);
  const { url, sweeper, errors } = await start({ sweeperDb: breakableDb });
  const first = await hold(url, ANA, { seats: ["A1"] });
  const second = await hold(url, BEN, { seats: ["A2"] });
  await setExpiry(db, first.id, -2_000);
  await setExpiry(db, second.id, -1_000);
  const working = broken.transaction;
  broken.transaction = (async () => {
    broken.transaction = working;
    throw new Error("The connection was lost");
  }) as unknown as Database["transaction"];

  await sweeper.runOnce();

  expect(await stored(first.id)).toEqual({ status: "held", tickets: ["held"] });
  expect(await stored(second.id)).toEqual({ status: "expired", tickets: [] });
  expect(errors).toMatchObject([
    { reservationId: first.id, err: { message: "The connection was lost" } },
  ]);
  await sweeper.runOnce();
  expect(await stored(first.id)).toEqual({ status: "expired", tickets: [] });
});

test("once started it runs repeatedly, and once stopped it does no more", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start({ intervalMs: 20 });
  onTestFinished(() => sweeper.stop());
  const [first, second, third] = [
    await hold(url, ANA, { seats: ["A1"] }),
    await hold(url, ANA, { seats: ["A2"] }),
    await hold(url, ANA, { seats: ["A10"] }),
  ];
  const isSwept = (id: string) =>
    vi.waitFor(async () => expect((await stored(id)).status).toBe("expired"));

  sweeper.start();
  await setExpiry(db, first!.id, -1_000);
  await isSwept(first!.id);
  await setExpiry(db, second!.id, -1_000);
  await isSwept(second!.id);
  await sweeper.stop();
  await setExpiry(db, third!.id, -1_000);
  await sleep(100);

  expect((await stored(third!.id)).status).toBe("held");
});

test("stopping waits for the refund under way and starts no more", async () => {
  const seats = Array.from({ length: 10 }, (_, n) => `A${n + 1}`);
  await insertConcert(db, { vipSeats: seats });
  const { url, sweeper } = await start();
  for (const { id } of await holdOnePerUser(url, seats)) await crashDuringPayment(id);
  await db("payment_attempts").update({ state: "refund_due" });
  const started = Promise.withResolvers<void>();
  provider.onRefund = async () => {
    started.resolve();
    await sleep(200);
  };

  sweeper.start();
  await started.promise;
  await sweeper.stop();

  const refunded = await db("payment_attempts").where({ state: "refunded" });
  expect(refunded.length).toBe(provider.refunds.length);
  expect(refunded.length).toBeLessThan(seats.length);
});

test("a provider that never answers does not delay freeing tickets or abandoning attempts", async () => {
  await insertConcert(db);
  const { url, sweeper } = await start({ intervalMs: 20, timeoutMs: 1_000 });
  onTestFinished(() => sweeper.stop());
  const stuck = await hold(url, ANA, { seats: ["A1"] });
  await crashDuringPayment(stuck.id);
  const { id } = await hold(url, BEN, { seats: ["A2"] });
  const started = Promise.withResolvers<void>();
  provider.onRefund = () => {
    started.resolve();
    return new Promise(() => {});
  };

  sweeper.start();
  await started.promise;
  await setExpiry(db, id, -1_000);
  const interrupted = await hold(url, BEN, { seats: ["A10"] });
  await crashDuringPayment(interrupted.id);

  await vi.waitFor(async () => {
    expect((await stored(id)).status).toBe("expired");
    expect(await attemptStates(interrupted.id)).toEqual(["refund_due"]);
  }, 500);
});
