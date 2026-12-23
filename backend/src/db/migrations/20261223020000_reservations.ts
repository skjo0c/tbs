import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("reservations", (table) => {
    table.uuid("id").primary().defaultTo(knex.fn.uuid());
    // There is no users table.
    table.uuid("user_id").notNullable();
    table
      .uuid("concert_id")
      .notNullable()
      .references("concerts.id")
      .onDelete("CASCADE");
    table
      .enu("status", ["held", "confirmed", "cancelled", "expired"])
      .notNullable()
      .defaultTo("held");
    table.timestamp("expires_at", { useTz: true }).notNullable();
    table
      .timestamp("created_at", { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    // Lets a ticket's foreign key check that its owner is for the same concert.
    table.unique(["id", "concert_id"]);
  });

  // What was chosen, kept here because the tickets can later be resold.
  await knex.schema.createTable("reservation_items", (table) => {
    table
      .uuid("reservation_id")
      .notNullable()
      .references("reservations.id")
      .onDelete("CASCADE");
    table
      .uuid("tier_id")
      .notNullable()
      .references("tiers.id")
      .onDelete("CASCADE");
    table.integer("quantity").notNullable().checkPositive();
    // Empty when the tier is unseated.
    table.specificType("seat_labels", "text[]").notNullable();
    table.primary(["reservation_id", "tier_id"]);
  });

  // There were no reservations until now, so any owner is made-up test data.
  await knex("tickets")
    .whereNot({ status: "available" })
    .update({ status: "available", reservation_id: null });
  await knex.schema.alterTable("tickets", (table) => {
    table
      .foreign(["reservation_id", "concert_id"])
      .references(["id", "concert_id"])
      .inTable("reservations");
    table.index("reservation_id");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex("tickets")
    .whereNot({ status: "available" })
    .update({ status: "available", reservation_id: null });
  await knex.schema.alterTable("tickets", (table) => {
    table.dropForeign(["reservation_id", "concert_id"]);
    table.dropIndex("reservation_id");
  });
  await knex.schema.dropTable("reservation_items");
  await knex.schema.dropTable("reservations");
}
