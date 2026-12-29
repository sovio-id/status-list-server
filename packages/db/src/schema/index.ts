import { env } from "@status-list-server/env/server";
import { isPostgresUrl } from "../dialect";
import { statusListsTable as postgresTable } from "./postgres";
import { statusListsTable as sqliteTable } from "./sqlite";

// Typed as the SQLite table for both databases: the columns have the same
// names and the same TypeScript types, and it lets the queries be written
// once. The test suite runs on both databases to keep this true.
export const statusListsTable = isPostgresUrl(env.DATABASE_URL)
  ? (postgresTable as unknown as typeof sqliteTable)
  : sqliteTable;
