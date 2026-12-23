import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // Every hold counts what its user already has for the concert.
  await knex.schema.alterTable("reservations", (table) => {
    table.index(["user_id", "concert_id"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("reservations", (table) => {
    table.dropIndex(["user_id", "concert_id"]);
  });
}
