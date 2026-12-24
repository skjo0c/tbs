import { createTestDatabase } from "./database.ts";

export default async function setup() {
  const db = createTestDatabase();
  try {
    await db.migrate.latest();
    // Every hold saves one, and tests never share them.
    await db("idempotency_keys").delete();
  } finally {
    await db.destroy();
  }
}
