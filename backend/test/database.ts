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
 * Its `transaction` can be replaced, to fail as a broken connection would. When
 * that is done during the charge, the next transaction is the one that settles.
 */
export function breakable(db: Database) {
  const broken = { transaction: db.transaction.bind(db) as Database["transaction"] };
  const paymentsDb = new Proxy(db, {
    get: (target, key) =>
      key === "transaction" ? broken.transaction : Reflect.get(target, key),
  });
  return { broken, paymentsDb };
}
