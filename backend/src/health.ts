import type { Database } from "./db/database.ts";
import { ApiError } from "./errors.ts";

const QUERY_TIMEOUT_MS = 2_000;

export interface Health {
  /** Rejects with a 503 if the database does not answer. */
  check(): Promise<void>;
}

export function createHealth({ db }: { db: Database }): Health {
  return {
    async check() {
      try {
        await db.select(1).timeout(QUERY_TIMEOUT_MS);
      } catch (cause) {
        throw new ApiError(
          503,
          "DATABASE_UNAVAILABLE",
          "The database is not answering",
          { cause },
        );
      }
    },
  };
}
