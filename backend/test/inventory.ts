import type { Database } from "../src/db/database.ts";

const HOUR = 60 * 60_000;

export const CONCERT = "0b8f0c86-54a5-4d0c-9d0c-6d5f0a3b7e01";
export const VIP = "1c9f1d97-65b6-4e1d-8e1d-7e6f1b4c8f11";
export const GENERAL = "2dafe2a8-76c7-4f2e-9f2e-8f7a2c5d9a12";

export interface Inventory {
  startsAt?: Date;
  vipSeats?: string[];
  generalTickets?: number;
}

/** A concert with a seated VIP tier at $100 and unseated General Admission at $10. */
export async function insertConcert(
  db: Database,
  {
    startsAt = new Date(Date.now() + HOUR),
    vipSeats = ["A10", "A2", "A1"],
    generalTickets = 4,
  }: Inventory = {},
) {
  await db("concerts").insert({ id: CONCERT, name: "Test", starts_at: startsAt });
  await db("tiers").insert([
    { id: GENERAL, concert_id: CONCERT, name: "General Admission", price_cents: 1_000, seated: false },
    { id: VIP, concert_id: CONCERT, name: "VIP", price_cents: 10_000, seated: true },
  ]);
  await db("tickets").insert([
    ...vipSeats.map((seat_label) => ({
      concert_id: CONCERT,
      tier_id: VIP,
      seat_label,
    })),
    ...Array.from({ length: generalTickets }, () => ({
      concert_id: CONCERT,
      tier_id: GENERAL,
    })),
  ]);
}

export const setExpiry = (db: Database, reservationId: string, msFromNow: number) =>
  db("reservations")
    .where({ id: reservationId })
    .update({ expires_at: new Date(Date.now() + msFromNow) });
