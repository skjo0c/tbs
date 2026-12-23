import type { ConcertSummary } from "@tbs/shared";
import type { Database } from "./db/database.ts";

export interface Concerts {
  /** Concerts that have not started, soonest first. */
  listUpcoming(): Promise<ConcertSummary[]>;
}

interface ConcertRow {
  id: string;
  name: string;
  starts_at: Date;
}

export function createConcerts({ db }: { db: Database }): Concerts {
  return {
    async listUpcoming() {
      const rows = await db<ConcertRow>("concerts")
        .select("id", "name", "starts_at")
        .where("starts_at", ">", db.fn.now())
        .orderBy(["starts_at", "id"]);
      return rows.map(({ id, name, starts_at }) => ({
        id,
        name,
        startsAt: starts_at.toISOString(),
      }));
    },
  };
}
