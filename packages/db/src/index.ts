import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { env } from "@status-list-server/env/server";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

import * as schema from "./schema";

export * from "./queries/status-lists";
export * from "./schema";

const client = createClient({
  url: env.DATABASE_URL,
});

// - WAL lets reads run while a write is in progress; it is stored in the
//   database file, so it holds for every connection and process.
// - busy_timeout makes a statement wait for a lock (e.g. held by the
//   backfill script or a migration) instead of failing with SQLITE_BUSY.
// - synchronous=NORMAL is the recommended level with WAL: a commit cannot
//   corrupt the database, and only a power loss can undo the latest ones.
// busy_timeout and synchronous apply per connection. The libsql client keeps
// using this connection unless transaction() is called, which this package
// never does.
await client.executeMultiple(
  "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;",
);

export const db = drizzle({ client, schema });

await migrate(db, {
  migrationsFolder: fileURLToPath(new URL("./migrations", import.meta.url)),
});
