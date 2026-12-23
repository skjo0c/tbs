# One row per ticket, locked in Postgres

Every ticket is its own row, and a hold claims rows with `FOR UPDATE SKIP LOCKED`, so buyers of different tickets never wait for each other and no ticket can have two owners. Seated tiers claim the exact seats chosen; General Admission claims any free rows.

## Considered Options

- **A counter per tier:** fewer rows, but every buyer queues on the same row, and it cannot represent chosen seats.
- **Redis locks or counters:** fast, but adds a second source of truth that can disagree with Postgres.

## Consequences

- A ticket another request is claiming at that instant counts as unavailable. If that request then fails, a buyer may wrongly be told there were too few. This under-sells for a moment; it never oversells.
- An expired hold's tickets are claimable at once, so correctness never depends on the sweeper.
