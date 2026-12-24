import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { ConfirmRequest, ReservationResponse } from "@tbs/shared";
import type { Knex } from "knex";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { Database } from "../src/db/database.ts";
import { createPayments } from "../src/payments.ts";
import { createReservations } from "../src/reservations.ts";
import { createSweeper } from "../src/sweeper.ts";
import {
  ANA,
  BEN,
  getStatus,
  hold,
  PAY_VIP,
  postCancel,
  postConfirm,
  postHold,
  read,
  readRefusal,
} from "./client.ts";
import { breakable, createTestDatabase } from "./database.ts";
import { createFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { CONCERT, insertConcert, setExpiry, VIP } from "./inventory.ts";
import { serve } from "./server.ts";

let db: Database;
let provider: FakeProvider;
let key: string;
beforeAll(() => {
  db = createTestDatabase();
});
beforeEach(async () => {
  provider = createFakeProvider();
  key = randomUUID();
  await db("concerts").delete();
  await insertConcert(db);
});
afterAll(() => db.destroy());

async function start({
  timeoutMs,
  paymentsDb = db,
}: { timeoutMs?: number; paymentsDb?: Database } = {}) {
  const logger = pino({ level: "silent" });
  const payments = createPayments({ db: paymentsDb, provider, logger, timeoutMs });
  const url = await serve({ reservations: createReservations({ db }), payments });
  return { url, sweeper: createSweeper({ db, payments, logger }) };
}

const DECLINE: ConfirmRequest = { ...PAY_VIP, outcome: "decline" };

/** Sends the same request twice, and checks that the second only repeats the first. */
async function expectReplay(
  send: () => Promise<Response>,
  status: number,
  beforeRepeat: () => Promise<unknown> = async () => {},
) {
  const first = await send();
  const body = await first.text();
  expect(first.status, body).toBe(status);
  const charges = provider.charges.length;
  await beforeRepeat();

  const repeat = await send();

  expect(repeat.status).toBe(status);
  expect(await repeat.text()).toBe(body);
  expect(provider.charges).toHaveLength(charges);
  return JSON.parse(body);
}

test("a repeated payment gets the first result and is charged once", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  const paid = await expectReplay(() => postConfirm(url, ANA, id, PAY_VIP, key), 200);

  expect(paid).toMatchObject({ id, status: "confirmed" });
  expect(provider.charges).toHaveLength(1);
  expect(provider.refunds).toEqual([]);
});

test.each([
  ["no", {}],
  ["an empty", { "Idempotency-Key": "" }],
  ["an overlong", { "Idempotency-Key": "k".repeat(256) }],
])("a payment with %s Idempotency-Key is a 400 and charges nothing", async (_name, headers) => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  const response = await fetch(`${url}/reservations/${id}/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": ANA, ...headers },
    body: JSON.stringify(PAY_VIP),
  });

  const { message } = await readRefusal(response, 400, "INVALID_REQUEST");
  expect(message).toContain("Idempotency-Key");
  expect(provider.charges).toEqual([]);
});

test("a repeated payment gets the first decline, and only a new key makes a new attempt", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });

  const declined = await expectReplay(() => postConfirm(url, ANA, id, DECLINE, key), 402);

  expect(declined.error.code).toBe("PAYMENT_DECLINED");
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
  expect(provider.charges).toHaveLength(2);
  // The old key still repeats its own result.
  await read(await postConfirm(url, ANA, id, DECLINE, key), 402);
  expect(provider.charges).toHaveLength(2);
});

test("a repeated payment gets the first 409 that charged nothing, even once it could be paid", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const setPrice = (price_cents: number) =>
    db("tiers").where({ id: VIP }).update({ price_cents });
  await setPrice(500);

  const refused = await expectReplay(
    () => postConfirm(url, ANA, id, PAY_VIP, key),
    409,
    () => setPrice(10_000),
  );

  expect(refused.error).toMatchObject({ code: "PRICE_CHANGED", details: { totalCents: 500 } });
  expect(provider.charges).toEqual([]);
  await read(await postConfirm(url, ANA, id, PAY_VIP), 200);
});

test("a repeated payment gets the first 409 whose charge was refunded, and refunds once", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = async () => void (await setExpiry(db, id, -1_000));

  const expired = await expectReplay(() => postConfirm(url, ANA, id, PAY_VIP, key), 409);

  expect(expired.error).toMatchObject({
    code: "HOLD_EXPIRED",
    message: expect.stringContaining("refunded"),
  });
  expect(provider.refunds).toEqual([provider.charges[0]!.attemptId]);
});

test("a repeated payment that was cancelled midway says again that it is refunded", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = async () => void (await read(await postCancel(url, ANA, id), 200));

  const cancelled = await expectReplay(() => postConfirm(url, ANA, id, PAY_VIP, key), 409);

  expect(cancelled.error).toMatchObject({
    code: "RESERVATION_CANCELLED",
    message: expect.stringContaining("refunded"),
  });
});

test("a repeat during the payment is a 409 that is not stored", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const first = postConfirm(url, ANA, id, PAY_VIP, key);
  await started;

  const otherKey = randomUUID();
  for (const during of [key, key, otherKey]) {
    await readRefusal(
      await postConfirm(url, ANA, id, PAY_VIP, during),
      409,
      "PAYMENT_IN_PROGRESS",
    );
  }
  resume();

  const paid = await read(await first, 200);
  expect(await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200)).toEqual(paid);
  // Not stored for a key that never began a payment either.
  await readRefusal(
    await postConfirm(url, ANA, id, PAY_VIP, otherKey),
    409,
    "ALREADY_CONFIRMED",
  );
  expect(provider.charges).toHaveLength(1);
});

test("parallel duplicates of a payment produce one charge", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  // Slower than the others take to be refused.
  provider.onCharge = () => sleep(300);

  const responses = await Promise.all(
    Array.from({ length: 10 }, () => postConfirm(url, ANA, id, PAY_VIP, key)),
  );

  expect(responses.map(({ status }) => status).sort()).toEqual([200, ...Array(9).fill(409)]);
  expect(provider.charges).toHaveLength(1);
  expect(provider.refunds).toEqual([]);
});

test("a key used for a different payment is a 422, during and after the first", async () => {
  const { url } = await start();
  const first = await hold(url, ANA, { seats: ["A1"] });
  const second = await hold(url, ANA, { seats: ["A2"] });
  const expectMismatches = async () => {
    for (const send of [
      () => postConfirm(url, ANA, second.id, PAY_VIP, key),
      () => postConfirm(url, ANA, first.id, DECLINE, key),
      () => postHold(url, ANA, { concertId: CONCERT, seats: ["A10"] }, key),
    ]) {
      await readRefusal(await send(), 422, "IDEMPOTENCY_MISMATCH");
    }
  };
  const { started, resume } = provider.pause();
  const payment = postConfirm(url, ANA, first.id, PAY_VIP, key);
  await started;

  await expectMismatches();
  resume();
  await read(await payment, 200);
  await expectMismatches();

  expect(provider.charges).toHaveLength(1);
  expect(await getStatus(url, ANA, second.id)).toBe("held");
});

test("the same reservation ID in capitals is the same payment", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const paid = await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200);

  const repeat = await postConfirm(url, ANA, id.toUpperCase(), PAY_VIP, key);

  expect(await read(repeat, 200)).toEqual(paid);
});

test("two users can pay with the same key", async () => {
  const { url } = await start();
  const ana = await hold(url, ANA, { seats: ["A1"] });
  const ben = await hold(url, BEN, { seats: ["A2"] });

  await read(await postConfirm(url, ANA, ana.id, PAY_VIP, key), 200);
  const paid = await read(await postConfirm(url, BEN, ben.id, PAY_VIP, key), 200);

  expect(paid).toMatchObject({ id: ben.id, status: "confirmed" });
  expect(provider.charges).toHaveLength(2);
});

test("a payment's key counts as unused after 24 hours", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const age = (hours: number) =>
    db("idempotency_keys")
      .where({ key })
      .update({ created_at: new Date(Date.now() - hours * 60 * 60_000) });
  await read(await postConfirm(url, ANA, id, DECLINE, key), 402);

  await age(23.9);
  await read(await postConfirm(url, ANA, id, DECLINE, key), 402);
  expect(provider.charges).toHaveLength(1);

  await age(24.1);
  const paid = await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200);
  expect(await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200)).toEqual(paid);
  expect(provider.charges).toHaveLength(2);
});

test("a 400 or 404 is not stored, so the key can still pay", async () => {
  const { url } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  await read(await postConfirm(url, ANA, id, { totalCents: 1.5 }, key), 400);
  await read(await postConfirm(url, ANA, randomUUID(), PAY_VIP, key), 404);

  await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200);
});

test.each<[string, () => Promise<void>, number]>([
  ["timed out", () => new Promise(() => {}), 504],
  ["failed", () => Promise.reject(new Error("The provider is down")), 500],
])("repeating a payment that %s makes a new attempt, and only its charge is kept", async (_name, onCharge, status) => {
  const { url, sweeper } = await start({ timeoutMs: 50 });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  provider.onCharge = onCharge;
  await read(await postConfirm(url, ANA, id, PAY_VIP, key), status);
  provider.onCharge = async () => {};

  await expectReplay(() => postConfirm(url, ANA, id, PAY_VIP, key), 200);
  await sweeper.runOnce();

  const [first, second] = provider.charges;
  expect(provider.charges).toHaveLength(2);
  expect(provider.refunds).toEqual([first!.attemptId]);
  expect(provider.kept).toEqual(new Set([second!.attemptId]));
});

test("repeating an abandoned payment makes a new attempt, whose result the old one cannot replace", async () => {
  const { url, sweeper } = await start();
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { started, resume } = provider.pause();
  const abandoned = postConfirm(url, ANA, id, PAY_VIP, key);
  await started;
  await db("payment_attempts")
    .where({ reservation_id: id })
    .update({ created_at: new Date(Date.now() - 61_000) });
  await readRefusal(await postConfirm(url, ANA, id, PAY_VIP, key), 409, "PAYMENT_IN_PROGRESS");
  await sweeper.runOnce();
  provider.onCharge = async () => {};

  const paid = await read<ReservationResponse>(await postConfirm(url, ANA, id, PAY_VIP, key), 200);
  resume();
  await readRefusal(await abandoned, 409, "ALREADY_CONFIRMED");

  expect(await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200)).toEqual(paid);
  expect(provider.charges).toHaveLength(2);
  expect(provider.kept).toEqual(new Set([provider.charges[1]!.attemptId]));
});

test("repeating a payment that could not be settled makes a new attempt", async () => {
  const { broken, breakableDb } = breakable(db);
  const { url } = await start({ paymentsDb: breakableDb });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { transaction } = broken;
  provider.onCharge = async () => {
    broken.transaction = (async () => {
      throw new Error("The connection was lost");
    }) as unknown as Database["transaction"];
  };
  await read(await postConfirm(url, ANA, id, PAY_VIP, key), 500);
  broken.transaction = transaction;
  provider.onCharge = async () => {};

  await read(await postConfirm(url, ANA, id, PAY_VIP, key), 200);

  expect(provider.kept).toEqual(new Set([provider.charges[1]!.attemptId]));
});

test("a repeat finds the decline whose answer was lost after it was saved", async () => {
  const { broken, breakableDb } = breakable(db);
  const { url } = await start({ paymentsDb: breakableDb });
  const { id } = await hold(url, ANA, { seats: ["A1"] });
  const { transaction } = broken;
  provider.onCharge = async () => {
    broken.transaction = (async (work: (trx: Knex.Transaction) => Promise<unknown>) => {
      await db.transaction(work);
      throw new Error("The reply to the commit was lost");
    }) as unknown as Database["transaction"];
  };
  await read(await postConfirm(url, ANA, id, DECLINE, key), 500);
  broken.transaction = transaction;

  await readRefusal(await postConfirm(url, ANA, id, DECLINE, key), 402, "PAYMENT_DECLINED");

  expect(provider.charges).toHaveLength(1);
});

test("a key whose payment timed out is still a 422 for a different payment", async () => {
  const { url } = await start({ timeoutMs: 50 });
  const first = await hold(url, ANA, { seats: ["A1"] });
  const second = await hold(url, ANA, { seats: ["A2"] });
  provider.onCharge = () => new Promise(() => {});
  await read(await postConfirm(url, ANA, first.id, PAY_VIP, key), 504);
  provider.onCharge = async () => {};

  await readRefusal(
    await postConfirm(url, ANA, second.id, PAY_VIP, key),
    422,
    "IDEMPOTENCY_MISMATCH",
  );

  expect(provider.charges).toHaveLength(1);
  await read(await postConfirm(url, ANA, first.id, PAY_VIP, key), 200);
});
