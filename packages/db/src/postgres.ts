import { fileURLToPath } from "node:url";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

// Any constant works, as long as every server uses the same one.
const MIGRATION_LOCK = 7_305_811_204;

/**
 * Drizzle does not lock while migrating, so two servers starting together
 * would both run the same migration and one would fail. The lock makes the
 * second one wait. It is held by a transaction, not by a session, so it is
 * always released, even through PgBouncer in transaction mode. That
 * transaction stays open on one connection while the other one migrates.
 */
async function migrateWithLock(url: string) {
  const client = new SQL(url, { max: 2 });
  try {
    await client.begin(async (lock) => {
      await lock`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`;
      await migrate(drizzle({ client }), {
        migrationsFolder: fileURLToPath(
          new URL("./migrations/postgres", import.meta.url),
        ),
      });
    });
  } finally {
    await client.close();
  }
}

/** Connects to PostgreSQL and brings the schema up to date. */
export async function openPostgres(url: string) {
  await migrateWithLock(url);
  // Bun closes an idle request after 10 seconds, so give up on an unreachable
  // database before that: the client then gets a 500, not a dropped connection.
  return drizzle({ client: new SQL(url, { connectionTimeout: 5 }) });
}
