import { createTestDatabase } from "./database.ts";

export default async function setup() {
  const db = createTestDatabase();
  try {
    await db.migrate.latest();
  } finally {
    await db.destroy();
  }
}
