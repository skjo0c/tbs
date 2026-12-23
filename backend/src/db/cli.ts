import { loadDatabaseConfig } from "../config.ts";
import { createDatabase, databaseName, type Database } from "./database.ts";

const config = loadDatabaseConfig();
const name = databaseName(config.DATABASE_URL);

async function migrate(db: Database) {
  const [, applied] = await db.migrate.latest();
  console.log(`${name}: ${applied.length} migration(s) applied`);
}

async function seed(db: Database) {
  const [files] = await db.seed.run();
  console.log(`${name}: ${files.length} seed file(s) run`);
}

async function reset(db: Database) {
  if (name !== "tbs_dev") {
    throw new Error(`Refusing to reset "${name}": only tbs_dev can be reset`);
  }
  await db.schema.dropSchemaIfExists("public", true);
  await db.schema.createSchema("public");
  await migrate(db);
  await seed(db);
}

const commands: Record<string, (db: Database) => Promise<void>> = {
  migrate,
  seed,
  reset,
};

const command = commands[process.argv[2] ?? ""];
if (!command) {
  throw new Error(`Usage: db <${Object.keys(commands).join("|")}>`);
}

const db = createDatabase({ url: config.DATABASE_URL, poolSize: 1 });
try {
  await command(db);
} finally {
  await db.destroy();
}
