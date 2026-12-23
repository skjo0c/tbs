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
  {
    name: "VIP",
    price_cents: 10_000,
    seated: true,
    seatLabels: labelSeats("ABCDE", 20),
  },
  {
    name: "Front Row",
    price_cents: 5_000,
    seated: true,
    seatLabels: labelSeats("FGHIJKLMNO", 50),
  },
  { name: "General Admission", price_cents: 1_000, seated: false, quantity: 5_000 },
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
          tiers.map(({ name, price_cents, seated }) => ({
            concert_id: id,
            name,
            price_cents,
            seated,
          })),
        ),
      )
      .onConflict(["concert_id", "name"])
      .ignore();
    for (const { id } of concerts) await seedTickets(trx, id);
  });
}

async function seedTickets(trx: Knex.Transaction, concertId: string) {
  for (const { name, seatLabels, quantity = 0 } of tiers) {
    const tier = await trx("tiers")
      .where({ concert_id: concertId, name })
      .first("id");
    const ticket = { concert_id: concertId, tier_id: tier.id };
    if (seatLabels) {
      await trx("tickets")
        .insert(seatLabels.map((seat_label) => ({ ...ticket, seat_label })))
        .onConflict(["concert_id", "seat_label"])
        .ignore();
      continue;
    }
    const [existing] = await trx("tickets")
      .where({ tier_id: tier.id })
      .count({ count: "*" });
    const missing = quantity - Number(existing?.count);
    if (missing > 0) {
      await trx("tickets").insert(Array.from({ length: missing }, () => ticket));
    }
  }
}

/** Every seat of the given rows: A1, A2 and so on. */
function labelSeats(rows: string, seatsPerRow: number): string[] {
  return [...rows].flatMap((row) =>
    Array.from({ length: seatsPerRow }, (_, index) => `${row}${index + 1}`),
  );
}

function onTheHour(daysAhead: number): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + daysAhead);
  date.setUTCMinutes(0, 0, 0);
  return date;
}
