import { env } from "@status-list-server/env/server";
import { isPostgresUrl } from "./dialect";
import type { openSqlite } from "./sqlite";

export * from "./dialect";
export * from "./errors";
export * from "./queries/status-lists";
export * from "./schema";

type Db = Awaited<ReturnType<typeof openSqlite>>;

// The driver is imported only when it is used, so a server on PostgreSQL does
// not load libsql's native binding. For the type, see ./schema/index.ts.
export const db: Db = isPostgresUrl(env.DATABASE_URL)
  ? ((await (
      await import("./postgres")
    ).openPostgres(env.DATABASE_URL)) as unknown as Db)
  : await (await import("./sqlite")).openSqlite(env.DATABASE_URL);
