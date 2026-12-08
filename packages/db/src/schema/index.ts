import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const statusListsTable = sqliteTable("status_lists", {
  id: text("id").primaryKey(),
  status_list: text("status_list").notNull(),
  format: text("format").notNull().default("token"),
  version: integer("version").notNull().default(0),
  // JSON metadata read from status_list when it was written (entry count,
  // bits/statusSize, ttl...), so reads do not decompress the list. Null for
  // rows written before this column existed; filled in on first read.
  meta: text("meta"),
  created_at: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updated_at: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`)
    .$onUpdateFn(() => new Date()),
});
