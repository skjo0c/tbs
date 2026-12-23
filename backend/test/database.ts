import { loadTestConfig } from "../src/config.ts";
import {
  createDatabase,
  databaseName,
  type Database,
} from "../src/db/database.ts";

/** Connects to tbs_test, and refuses any other database. */
export function createTestDatabase(): Database {
  const url = loadTestConfig().TEST_DATABASE_URL;
  const name = databaseName(url);
  if (name !== "tbs_test") {
    throw new Error(`Tests must use tbs_test, but TEST_DATABASE_URL is "${name}"`);
  }
  return createDatabase({ url, poolSize: 10 });
}
