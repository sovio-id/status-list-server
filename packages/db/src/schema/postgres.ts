import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Keep the columns in step with ./sqlite.ts: the queries are shared.
export const statusListsTable = pgTable("status_lists", {
  id: text("id").primaryKey(),
  status_list: text("status_list").notNull(),
  format: text("format").notNull().default("token"),
  version: integer("version").notNull().default(0),
  meta: text("meta"),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
});
