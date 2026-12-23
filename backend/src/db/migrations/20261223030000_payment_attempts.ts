import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // The ID is also the provider's idempotency key.
  await knex.schema.createTable("payment_attempts", (table) => {
    table.uuid("id").primary().defaultTo(knex.fn.uuid());
    table
      .uuid("reservation_id")
      .notNullable()
      .references("reservations.id")
      .onDelete("CASCADE");
    table.integer("amount_cents").notNullable().checkPositive();
    // Price in cents by tier ID, as they were when the attempt began.
    table.jsonb("unit_prices").notNullable();
    table
      .enu("state", ["in_progress", "succeeded", "declined", "refund_due", "refunded"])
      .notNullable()
      .defaultTo("in_progress");
    table
      .timestamp("created_at", { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.unique(["reservation_id"], {
      indexName: "payment_attempts_one_in_progress",
      predicate: knex.whereRaw("state = 'in_progress'"),
    });
    // Lets a reservation's foreign key check that the attempt was for it.
    table.unique(["id", "reservation_id"]);
    table.index("reservation_id");
  });

  await knex.schema.alterTable("reservations", (table) => {
    // The attempt that confirmed it.
    table.uuid("payment_attempt_id");
    table
      .foreign(["payment_attempt_id", "id"])
      .references(["id", "reservation_id"])
      .inTable("payment_attempts");
    table.check(
      "(status = 'confirmed') = (payment_attempt_id is not null)",
      undefined,
      "reservations_attempt_if_confirmed",
    );
  });

  await knex.schema.alterTable("reservation_items", (table) => {
    // For one ticket. Null until the reservation is confirmed.
    table.integer("price_paid_cents").checkPositive();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("reservation_items", (table) => {
    table.dropColumn("price_paid_cents");
  });
  await knex.schema.alterTable("reservations", (table) => {
    table.dropChecks("reservations_attempt_if_confirmed");
    table.dropColumn("payment_attempt_id");
  });
  await knex.schema.dropTable("payment_attempts");
}
