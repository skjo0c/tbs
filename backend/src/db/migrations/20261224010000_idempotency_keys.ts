import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("idempotency_keys", (table) => {
    table.uuid("user_id").notNullable();
    table.text("key").notNullable();
    // Of the request the key was first used for.
    table.text("fingerprint").notNullable();
    // Null until the request has a result. Not jsonb, which reorders fields, so
    // that a repeat gets exactly the same body.
    table.json("result");
    table
      .timestamp("created_at", { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());
    table.primary(["user_id", "key"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("idempotency_keys");
}
