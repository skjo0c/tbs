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

/**
 * A database whose `transaction` can be replaced through `broken`, to fail as a
 * broken connection would, or to act just before or after the real one. When that
 * is done during a charge, the next transaction is the one that settles.
 */
export function breakable(db: Database) {
  const broken = { transaction: db.transaction.bind(db) as Database["transaction"] };
  const breakableDb = new Proxy(db, {
    get: (target, key) =>
      key === "transaction" ? broken.transaction : Reflect.get(target, key),
  });
  return { broken, breakableDb };
}
