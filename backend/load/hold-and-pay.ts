import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import os from "node:os";
import { fileURLToPath } from "node:url";
import type {
  ConcertListResponse,
  ConcertResponse,
  ConfirmRequest,
  HoldRequest,
  ReservationResponse,
} from "@tbs/shared";
import autocannon, { type Request, type Result } from "autocannon";
import { loadDatabaseConfig } from "../src/config.ts";
import { createDatabase, type Database } from "../src/db/database.ts";

/**
 * Measures how long holding and paying take when every user wants the same
 * unseated tier. Runs the built API against a database of its own, which it
 * creates and drops, so `tbs_dev` is left alone.
 *
 * Usage: npm run load-test [-- <connections>]
 */

const LOAD_DATABASE = "tbs_load";
const PORT = 3099;
const URL_BASE = `http://127.0.0.1:${PORT}`;
/** With two tickets each, 4,000 of the tier's 5,000. */
const MAX_RESERVATIONS = 2_000;
const TICKETS_EACH = 2;

const connections = Number(process.argv[2] ?? 50);
if (!Number.isInteger(connections) || connections < 1 || connections > MAX_RESERVATIONS) {
  throw new Error(`Usage: npm run load-test [-- <connections, 1 to ${MAX_RESERVATIONS}>]`);
}
// The same number for each connection, so that all of them finish their last one.
const reservationCount = Math.floor(MAX_RESERVATIONS / connections) * connections;

const config = loadDatabaseConfig();
const loadUrl = new URL(config.DATABASE_URL);
loadUrl.pathname = `/${LOAD_DATABASE}`;

const admin = createDatabase({ url: config.DATABASE_URL, poolSize: 1 });
const dropDatabase = () =>
  admin.raw("drop database if exists ?? with (force)", [LOAD_DATABASE]);
try {
  await dropDatabase();
  await admin.raw("create database ??", [LOAD_DATABASE]);
  const db = createDatabase({ url: loadUrl.href, poolSize: 1 });
  try {
    await db.migrate.latest();
    await db.seed.run();
    await withServer(() => measure(db));
  } finally {
    await db.destroy();
  }
} finally {
  await dropDatabase();
  await admin.destroy();
}

/** Runs the API in its own process, so that the load does not share its thread. */
async function withServer(work: () => Promise<void>) {
  const server = spawn(
    process.execPath,
    [fileURLToPath(new URL("../dist/main.js", import.meta.url))],
    {
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: loadUrl.href,
        PORT: String(PORT),
        LOG_LEVEL: "warn",
      },
      stdio: "inherit",
    },
  );
  const exited = once(server, "exit");
  try {
    await untilHealthy(() => server.exitCode !== null);
    await work();
  } finally {
    server.kill("SIGTERM");
    await exited;
  }
}

async function untilHealthy(hasExited: () => boolean) {
  for (let tries = 0; tries < 100; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (hasExited()) break;
    const response = await fetch(`${URL_BASE}/health`).catch(() => undefined);
    if (response?.ok) return;
  }
  throw new Error("The API did not start");
}

async function measure(db: Database) {
  const { concerts } = await getJson<ConcertListResponse>("/concerts");
  const [measured, warmUp] = concerts;
  // On a concert of its own, to leave the measured one's tickets alone.
  await holdAndPay(warmUp!.id);
  const times = await holdAndPay(measured!.id);

  console.log(
    `\n${os.cpus()[0]?.model}, ${os.cpus().length} threads, ` +
      `${(os.totalmem() / 2 ** 30).toFixed(1)} GiB, ${os.type()} ${os.release()}, ` +
      `Node ${process.version}\n` +
      `${reservationCount} reservations of ${TICKETS_EACH} tickets, ${connections} connections, ` +
      `${config.DATABASE_POOL_SIZE} database connections, ` +
      `${Math.round(reservationCount / times.seconds)} reservations/s\n`,
  );
  console.table({ Hold: summarise(times.holdTimes), Pay: summarise(times.payTimes) });

  const [sold] = await db("tickets")
    .where({ concert_id: measured!.id, status: "sold" })
    .count<{ count: number }[]>({ count: "id" });
  if (sold!.count !== reservationCount * TICKETS_EACH) {
    throw new Error(`Sold ${sold!.count} tickets, not ${reservationCount * TICKETS_EACH}`);
  }
}

/**
 * Each connection is one user after another. A user holds tickets, then pays as
 * soon as the hold is answered. Returns how long each request took, in ms.
 */
async function holdAndPay(concertId: string) {
  const { tiers } = await getJson<ConcertResponse>(`/concerts/${concertId}`);
  const tierId = tiers.find(({ seated }) => !seated)!.id;
  const holdBody = JSON.stringify({
    concertId,
    quantities: [{ tierId, quantity: TICKETS_EACH }],
  } satisfies HoldRequest);
  // Every user is a new one, because of the limit for one user.
  const headers = (userId: string) => ({
    "Content-Type": "application/json",
    "X-User-Id": userId,
    "Idempotency-Key": randomUUID(),
  });

  /** What a connection keeps between its user's two requests. */
  interface Session {
    userId?: string;
    reservation?: ReservationResponse;
  }
  const holdRequest: Request = {
    method: "POST",
    setupRequest: (request, session: Session) => {
      session.userId = randomUUID();
      return {
        ...request,
        path: "/reservations",
        headers: headers(session.userId),
        body: holdBody,
      };
    },
    onResponse: (status, body, session: Session) => {
      if (status === 201) session.reservation = JSON.parse(body) as ReservationResponse;
    },
  };
  const payRequest: Request = {
    method: "POST",
    setupRequest: (request, { userId, reservation }: Session) => {
      if (!userId || !reservation) {
        // The hold was refused. Nothing makes autocannon skip to the next user,
        // though its types do not say so. The run is failed below.
        return undefined as unknown as Request;
      }
      return {
        ...request,
        path: `/reservations/${reservation.id}/confirm`,
        headers: headers(userId),
        body: JSON.stringify({
          totalCents: reservation.totalCents,
          outcome: "success",
        } satisfies ConfirmRequest),
      };
    },
  };

  const holdTimes: number[] = [];
  const payTimes: number[] = [];
  const statuses = new Map<number, number>();
  const { errors, duration } = await new Promise<Result>((resolve, reject) => {
    const run = autocannon(
      {
        url: URL_BASE,
        connections,
        amount: reservationCount * 2,
        requests: [holdRequest, payRequest],
      },
      (error, result) => (error ? reject(error) : resolve(result)),
    );
    // autocannon's own percentiles skip the 95th and mix the two requests.
    run.on("response", (_client, status, _bytes, ms) => {
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
      // A hold answers 201, and a payment 200.
      if (status === 201) holdTimes.push(ms);
      if (status === 200) payTimes.push(ms);
    });
  });
  if (errors > 0 || holdTimes.length !== reservationCount || payTimes.length !== reservationCount) {
    throw new Error(
      `Not every reservation was paid for: ${errors} errors, ` +
        `statuses ${JSON.stringify(Object.fromEntries(statuses))}`,
    );
  }
  return { holdTimes, payTimes, seconds: duration };
}

function summarise(times: number[]) {
  const sorted = times.toSorted((a, b) => a - b);
  const percentile = (percent: number) =>
    Math.round(sorted[Math.ceil((percent / 100) * sorted.length) - 1]!);
  return {
    "p50 (ms)": percentile(50),
    "p95 (ms)": percentile(95),
    "p99 (ms)": percentile(99),
  };
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${URL_BASE}${path}`);
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);
  return (await response.json()) as T;
}
