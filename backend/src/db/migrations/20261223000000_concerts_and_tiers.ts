import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("concerts", (table) => {
    table.uuid("id").primary().defaultTo(knex.fn.uuid());
    table.text("name").notNullable();
    table.timestamp("starts_at", { useTz: true }).notNullable();
  });

  await knex.schema.createTable("tiers", (table) => {
    table.uuid("id").primary().defaultTo(knex.fn.uuid());
    table
      .uuid("concert_id")
      .notNullable()
      .references("concerts.id")
      .onDelete("CASCADE");
    table.text("name").notNullable();
    table.integer("price_cents").notNullable().checkPositive();
    table.boolean("seated").notNullable();
    table.unique(["concert_id", "name"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("tiers");
  await knex.schema.dropTable("concerts");
}
