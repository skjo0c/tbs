import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("idempotency_keys", (table) => {
    // The payment attempt that the key began, if any. It gives the key its result.
    table
      .uuid("payment_attempt_id")
      .unique()
      .references("payment_attempts.id")
      .onDelete("CASCADE");
    // For the sweeper, which looks for old ones every 30 seconds.
    table.index("created_at");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("idempotency_keys", (table) => {
    table.dropIndex("created_at");
    table.dropColumn("payment_attempt_id");
  });
}
