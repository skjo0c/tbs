# Concert ticket booking

Reserve and pay for concert tickets, such that the same ticket is never sold twice.

## Run it

You need Node 22.18 or later and Docker with Compose.

```sh
git clone https://github.com/skjo0c/tbs.git && cd tbs
npm install
cp .env.example .env
npm run db:up        # starts Postgres on port 5433 and waits until it is ready
npm run db:migrate
npm run db:seed
npm run dev
```

Open <http://localhost:5174>. It lists the upcoming concerts; open one to choose tickets (up to 10 for each user and
concert), hold them for five minutes, and pay or cancel. The payment is simulated: choose its result on the checkout
page, or leave it to chance, where `PAYMENT_DECLINE_RATE` sets how often it is declined. My bookings lists the user's
latest 50 reservations. The API is on port 3001, and <http://localhost:3001/health> shows whether it can reach the
database.

Every 30 seconds the API also tidies up after itself: it marks expired holds and frees their tickets, and refunds any
charge that a crash or timeout interrupted, retrying until the refund succeeds. It also deletes idempotency keys older
than 24 hours. Expired tickets are back on sale at once, without waiting for this.

To race two users, open the same concert in two tabs and pick a different demo user in each.

After pulling new code, run `npm run db:migrate` again.

## Commands

Run these from the root.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the API and the frontend, reloading on changes |
| `npm test` | Runs the tests against `tbs_test`, never `tbs_dev`. Needs `npm run db:up` first |
| `npm run load-test` | Measures how long holding and paying take locally. See [Load test](#load-test) |
| `npm run typecheck` | Type-checks every package |
| `npm run build` | Type-checks and builds every package |
| `npm run db:up` / `npm run db:down` | Starts / stops Postgres, keeping its data |
| `npm run db:migrate` | Applies new migrations to `tbs_dev` |
| `npm run db:seed` | Adds any missing demo data to `tbs_dev`, leaving existing rows alone |
| `npm run db:reset` | Empties `tbs_dev`, then migrates and seeds it again |

## Layout

- `backend`: the Express API. Migrations and seeds are in `backend/src/db`.
- `frontend`: the React app. In development it reaches the API through Vite's `/api` proxy.
- `shared`: the types of the HTTP API, used by both.

The words used here are defined in [GLOSSARY.md](GLOSSARY.md), and the two main decisions in [docs/adr](docs/adr).

## Architecture

```mermaid
flowchart LR
  browser["Browser<br/>React app"]

  subgraph api["API process (Express)"]
    concerts["Concerts<br/>1-second availability cache"]
    reservations["Reservations<br/>hold, cancel, list"]
    payments["Payments<br/>begin, charge, settle"]
    sweeper["Sweeper<br/>every 30 seconds"]
  end

  postgres[("Postgres<br/>tickets, reservations,<br/>payment attempts, idempotency keys")]
  provider["Payment provider<br/>(simulated, in the API process)"]

  browser -->|"browse, refresh every 5 s"| concerts
  browser -->|"hold, cancel, my bookings"| reservations
  browser -->|"pay"| payments
  concerts --> postgres
  reservations --> postgres
  payments -->|"two short transactions"| postgres
  payments -->|"charge, refund<br/>outside any transaction"| provider
  sweeper -->|"free expired tickets,<br/>delete old keys"| postgres
  sweeper -->|"recover interrupted payments"| payments
```

Postgres is the only source of truth. The API keeps nothing in memory but the availability cache, which is only a guide:
the hold decides. So any number of API processes can run side by side.

## How each race is prevented

| Race | What prevents it |
| --- | --- |
| Two users want the same ticket | Every ticket is one row. A hold locks the rows it wants with `FOR UPDATE SKIP LOCKED` and gives them an owner in the same transaction. Only one transaction can lock a row. The other skips it without waiting: a chosen seat is refused at once, and General Admission takes another free ticket if there is one. A hold gets all its tickets or rolls back. |
| A hold expires during its payment | After the charge, a short transaction locks the reservation's tickets and checks the actual time again. If the hold has expired or been cancelled, it is not confirmed and the charge is refunded. While the tickets are locked nobody else can claim them, so they cannot be resold between the check and the commit. |
| Two payment attempts for one hold | A payment attempt is saved before the charge, and a unique index allows one in progress for each reservation. A second is refused with `PAYMENT_IN_PROGRESS`. The attempt's ID is the provider's idempotency key, so one attempt never charges twice. |
| The same request sent twice | Holds and payments need an `Idempotency-Key`, unique for each user. A hold's key is saved in the same transaction as the hold, so a duplicate waits for the first and then gets its result. A payment's key is saved with its attempt: a duplicate is refused while that is in progress, then gets its result. If the attempt ended without one, such as by a timeout, any charge is refunded and a duplicate begins a new attempt. A key reused for a different request is a 422. |
| Parallel holds that together exceed 10 tickets | A hold takes a Postgres advisory lock on its user and concert before counting what the user has, so one user's holds for a concert take turns. A payment takes the same lock to settle, so a reservation confirmed just as its time runs out is still counted. |

If the API crashes during a payment, nobody knows whether the user was charged. After 60 seconds the sweeper makes that
attempt due a refund, and retries until the refund works. Refunding is safe to repeat, and does nothing if there was no
charge.

The tests run these races against a real Postgres. One has 200 users race for 100 seats, two to a seat: exactly 100 win.

## Prices

Prices rarely change, and there is no command to change one: it means editing `tiers.price_cents` in the database. A
hold guarantees the tickets, not their price, so holds follow the current price. If it changed since the user last saw
the total, paying charges nothing and shows the new total. The price is fixed when the successful payment attempt
begins, and a confirmed reservation keeps that price paid whatever happens later.

## Load test

`npm run load-test` builds the API, runs it against a temporary `tbs_load` database (`tbs_dev` is not touched), and
measures 2,000 reservations made with [autocannon](https://github.com/mcollina/autocannon). Each is for a new user, who
holds two General Admission tickets for the same concert, then pays at once. A warm-up of the same size on the other
concert comes first, so it takes about 35 seconds in all. Needs `npm run db:up` first. To change the number of
connections, run `npm run load-test -- 200`. The number of reservations is rounded down to a multiple of it.

**These are local results, not evidence for production.** The load generator, one API process and Postgres shared one
machine, with no network between them:

| Connections | Request | p50 | p95 | p99 |
| --- | --- | --- | --- | --- |
| 50 | Hold | 15 ms | **45 ms** | 108 ms |
| 50 | Pay | 330 ms | **421 ms** | 465 ms |
| 200 | Hold | 296 ms | **385 ms** | 509 ms |
| 200 | Pay | 865 ms | **983 ms** | 1,027 ms |

- **Machine:** AMD Ryzen 5 3600 (12 threads), 7.7 GiB of memory for WSL2, Linux 6.18, Node 26.14, Postgres 16.16 in
  Docker Desktop with its default settings.
- **Settings:** 10 database connections (`DATABASE_POOL_SIZE`), `LOG_LEVEL=warn`, every payment succeeding.
- **Pay includes the simulated provider**, which takes 200 to 400 ms by itself.

At 50 connections both are under 500 ms, at 133 reservations a second. At 200 connections one process reaches its limit,
at about 166 a second, and paying misses the target. The limit is the API's single JavaScript thread, which was using a
whole core. Raising the pool to 30 did not help. The answer is more API processes, not more database connections.

## Reaching production scale

The targets are 99.99% availability, about 1 million daily users with 50,000 at once, and booking p95 under 500 ms,
where booking means holding, then paying. The app as it stands, with one API process and one Postgres, does not meet
them, and the load test does not claim it does. The case is that the design can get there without changing how it
prevents double-booking. The figures below are estimates to check with a full-scale test.

### 1 million daily users, 50,000 at once

- **An ordinary day is light.** If 1 in 10 users reserves tickets, that is 100,000 reservations a day, or about 1.2 a
  second on average. Even with half of them in one hour it is about 14 a second.
- **The start of a sale is what matters.** If 50,000 users all try to hold within a minute, that is about 830 holds a
  second. At the 133 reservations a second measured here, that is at least 7 API processes; plan for about twice that.
- **Reading is the larger load.** 50,000 open concert pages refreshing every 5 seconds make 10,000 requests a second, at
  18 KB each before compression.

What would have to change:

1. Run many API processes behind a load balancer. They share nothing, and the sweeper is safe on several at once.
2. Serve the frontend from a CDN, and let it keep concert responses for a second too. The API would have to send a
   `Cache-Control` header. Nearly all reads then stop before the API.
3. Put a transaction-mode connection pooler such as PgBouncer in front of Postgres, so that many processes do not
   exhaust its connections. All locks here last for one transaction, so they work through it.
4. Give Postgres a machine sized for the write peak. Users choosing different tickets do not wait for each other, but
   General Admission users all search the same rows, stepping over those that are locked or sold. This is the first
   thing to test at full scale.
5. Add a waiting room that admits users at the rate the database was shown to handle. This caps the peak, however
   popular the concert.
6. If one primary is ever too small, split the data by concert. No ticket lock or cap crosses concerts, though My
   bookings and idempotency keys, which belong to users, would need their own answer.

### Booking p95 under 500 ms

- **Hold:** one short transaction that does not queue for tickets, only behind the same user's other requests. With
  processes kept well below their limit, the local 45 ms leaves room for the network and a synchronous standby.
- **Pay:** mostly the provider's own time, which this app cannot shorten. No lock or database connection is kept during
  the charge, so a slow provider does not slow down holds. If a real provider's p95 is near 500 ms, paying would have to
  answer as soon as the attempt is saved and let the page wait for the result.

### 99.99% availability

That allows about 52 minutes of downtime a year, or 4 a month. What would have to change:

1. Run at least three API processes across separate zones, so that losing one zone is not an outage. Shutdown already
   finishes open requests, so releases can replace them one by one.
2. Give Postgres a standby in another zone, with automatic failover. Replication must be synchronous: otherwise a
   failover could forget a sale that was already confirmed, and sell its tickets again. A failover of a minute or so
   fits the budget, but only about four times a month.
3. Split the health check. `/health` fails when the database does, which is right for receiving traffic but must not
   make every process restart.
4. Keep migrations compatible with the release before, so that both can run during a rollout.
5. Add monitoring, alerts, tested backups and practised failovers. A tight budget is mostly lost to slow detection.

Crashes are already survivable: an interrupted hold rolls back, an interrupted payment is refunded, and a client can
safely repeat either. If the provider is down, browsing and holding still work, and a failed payment leaves its hold
payable until it expires.

## Known limits

- **`X-User-Id` is not authentication.** It identifies a user but proves nothing: anyone who sends another user's ID can
  see, pay for and cancel their reservations. The 10-ticket limit can be avoided by making up a new ID.
- **A brief false "sold out".** A ticket that another request is claiming at that instant counts as taken. If that
  request then fails, a user may have been told wrongly that there were too few. Trying again works. This never
  oversells.
- **Availability can be out of date** by the cache's second plus the page's five. The hold decides.
- **Payments are simulated.** No money moves.
- **An interrupted payment blocks its hold** until the sweeper finds it, 60 to 90 seconds later.
- **Confirmed reservations are final:** they cannot be cancelled or refunded.
- **There is no rate limit or waiting room,** so one client can take more than its share of the API.
- **My bookings shows the latest 50** reservations, without paging.
- **The frontend has no automated tests.**
