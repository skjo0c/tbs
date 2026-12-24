import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // The sweeper looks for these every 30 seconds, among rows that are mostly
  // finished with. Attempts in progress already have a partial index.
  await knex.schema.alterTable("reservations", (table) => {
    table.index(["expires_at"], "reservations_held_by_expiry", {
      predicate: knex.whereRaw("status = 'held'"),
    });
  });
  await knex.schema.alterTable("payment_attempts", (table) => {
    table.index(["created_at"], "payment_attempts_refund_due", {
      predicate: knex.whereRaw("state = 'refund_due'"),
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("payment_attempts", (table) => {
    table.dropIndex(["created_at"], "payment_attempts_refund_due");
  });
  await knex.schema.alterTable("reservations", (table) => {
    table.dropIndex(["expires_at"], "reservations_held_by_expiry");
  });
}
