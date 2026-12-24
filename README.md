# Concert ticket booking

Reserve and pay for concert tickets, such that the same ticket is never sold twice.

## Run it

You need Node 22.18 or later and Docker with Compose.

```sh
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

To race two users, open the same concert in two tabs and pick a different demo user in each. There is no login: the API
trusts the UUID in the `X-User-Id` header, which says who a user is but proves nothing.

After pulling new code, run `npm run db:migrate` again.

## Commands

Run these from the root.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the API and the frontend, reloading on changes |
| `npm test` | Runs the tests against `tbs_test`, never `tbs_dev`. Needs `npm run db:up` first |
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
