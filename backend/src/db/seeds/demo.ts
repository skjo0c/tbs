import type { Knex } from "knex";

// Fixed IDs, so that seeding again finds the same concerts.
const concerts = [
  {
    id: "5d0c7b52-3a0e-4a3c-9f0e-2b1f6c8d4e10",
    name: "The Paper Lanterns",
    daysAhead: 30,
  },
  {
    id: "c1a94e6f-8d27-4b65-a3f1-7e5d0b9c2a20",
    name: "Midnight Orchestra",
    daysAhead: 60,
  },
];

const tiers = [
  { name: "VIP", price_cents: 10_000, seated: true },
  { name: "Front Row", price_cents: 5_000, seated: true },
  { name: "General Admission", price_cents: 1_000, seated: false },
];

/** Adds whatever is missing and changes nothing that is already there. */
export async function seed(knex: Knex): Promise<void> {
  await knex.transaction(async (trx) => {
    await trx("concerts")
      .insert(
        concerts.map(({ id, name, daysAhead }) => ({
          id,
          name,
          starts_at: onTheHour(daysAhead),
        })),
      )
      .onConflict("id")
      .ignore();
    await trx("tiers")
      .insert(
        concerts.flatMap(({ id }) =>
          tiers.map((tier) => ({ concert_id: id, ...tier })),
        ),
      )
      .onConflict(["concert_id", "name"])
      .ignore();
  });
}

function onTheHour(daysAhead: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + daysAhead);
  date.setUTCMinutes(0, 0, 0);
  return date;
}
