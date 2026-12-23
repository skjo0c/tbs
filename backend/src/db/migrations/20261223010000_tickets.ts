import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // Lets a ticket's foreign key check that its tier belongs to its concert.
  await knex.schema.alterTable("tiers", (table) => {
    table.unique(["id", "concert_id"]);
  });

  await knex.schema.createTable("tickets", (table) => {
    table.uuid("id").primary().defaultTo(knex.fn.uuid());
    table.uuid("concert_id").notNullable();
    table.uuid("tier_id").notNullable();
    // Null when the tier is unseated.
    table.text("seat_label");
    table
      .enu("status", ["available", "held", "sold"])
      .notNullable()
      .defaultTo("available");
    // The owner. It has no foreign key until there is a reservations table.
    table.uuid("reservation_id");
    table
      .foreign(["tier_id", "concert_id"])
      .references(["id", "concert_id"])
      .inTable("tiers")
      .onDelete("CASCADE");
    table.unique(["concert_id", "seat_label"]);
    table.index(["tier_id", "status"]);
    table.check(
      "(status = 'available') = (reservation_id is null)",
      undefined,
      "tickets_owner_unless_available",
    );
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("tickets");
  await knex.schema.alterTable("tiers", (table) => {
    table.dropUnique(["id", "concert_id"]);
  });
}
