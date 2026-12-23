import { fileURLToPath } from "node:url";
import knex, { type Knex } from "knex";
import pg from "pg";
import type { Logger } from "pino";

export type Database = Knex;

export interface DatabaseOptions {
  url: string;
  poolSize: number;
  logger?: Logger;
}

const directory = (name: string) =>
  fileURLToPath(new URL(name, import.meta.url));

// Postgres counts are 64-bit, which pg returns as strings by default.
const types = new pg.TypeOverrides();
types.setTypeParser(pg.types.builtins.INT8, Number);

export function createDatabase({
  url,
  poolSize,
  logger,
}: DatabaseOptions): Database {
  return knex({
    client: "pg",
    connection: { connectionString: url, types } as Knex.PgConnectionConfig,
    pool: { min: 0, max: poolSize },
    // Without this Knex prints its own messages as plain text.
    ...(logger && {
      log: {
        debug: (message: unknown) => logger.debug({ knex: message }, "knex"),
        warn: (message: unknown) => logger.warn({ knex: message }, "knex"),
        error: (message: unknown) => logger.error({ knex: message }, "knex"),
        deprecate: (method: string, alternative: string) =>
          logger.warn({ method, alternative }, "knex deprecation"),
      },
    }),
    acquireConnectionTimeout: 5_000,
    migrations: {
      directory: directory("./migrations"),
      extension: "ts",
      loadExtensions: [".ts"],
    },
    seeds: {
      directory: directory("./seeds"),
      extension: "ts",
      loadExtensions: [".ts"],
    },
  });
}

export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}
