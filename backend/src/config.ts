import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const envFile = fileURLToPath(new URL("../../.env", import.meta.url));

const databaseUrl = z.url({ protocol: /^postgres(ql)?$/ });

const databaseSchema = z.object({
  DATABASE_URL: databaseUrl,
  DATABASE_POOL_SIZE: z.coerce.number().int().positive().default(10),
});

const serverSchema = databaseSchema.extend({
  AVAILABILITY_CACHE_MS: z.coerce.number().int().min(0).default(1_000),
  PAYMENT_DECLINE_RATE: z.coerce.number().min(0).max(1).default(0.1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
});

const testSchema = z.object({ TEST_DATABASE_URL: databaseUrl });

export const loadDatabaseConfig = () => load(databaseSchema);
export const loadServerConfig = () => load(serverSchema);
export const loadTestConfig = () => load(testSchema);

/** Reads settings from the environment, then from the root `.env` for any not set there. */
function load<T extends z.ZodType>(schema: T): z.output<T> {
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const result = schema.safeParse(process.env);
  if (!result.success) {
    throw new Error(
      `Invalid configuration. Copy .env.example to .env, or fix:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
