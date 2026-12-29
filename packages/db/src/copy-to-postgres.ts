import { existsSync } from "node:fs";
import { createClient, type Row } from "@libsql/client";
import { inArray, sql } from "drizzle-orm";
import { isPostgresUrl } from "./dialect";
import { openPostgres } from "./postgres";
import { statusListsTable } from "./schema/postgres";

type NewRow = typeof statusListsTable.$inferInsert;

/**
 * SQLite stores seconds. Rows written before migration 0001 can instead hold
 * that column's old default, an ISO date with quotes around it, as text.
 */
function toDate(value: unknown, id: unknown): Date {
  const date =
    typeof value === "string"
      ? new Date(value.replaceAll('"', ""))
      : new Date(Number(value) * 1000);
  if (value === null || Number.isNaN(date.getTime())) {
    throw new Error(`Status list ${id} has an invalid date: ${value}`);
  }
  return date;
}

const toNewRow = (row: Row) => ({
  id: String(row.id),
  status_list: String(row.status_list),
  format: String(row.format),
  // The version is the ETag, so it must not change.
  version: Number(row.version),
  meta: row.meta === null ? null : String(row.meta),
  created_at: toDate(row.created_at, row.id),
  updated_at: toDate(row.updated_at, row.id),
});

const fingerprint = (row: NewRow) =>
  JSON.stringify([
    row.id,
    row.status_list,
    row.format,
    row.version,
    row.meta,
    row.created_at,
    row.updated_at,
  ]);

/**
 * Copies every status list from SQLite to an empty PostgreSQL database and
 * reads each one back to compare it. It is one transaction: if anything
 * fails, PostgreSQL stays empty. The SQLite data is only read.
 */
export async function copySqliteToPostgres(
  sourceUrl: string,
  targetUrl: string,
  batchSize = 50,
): Promise<number> {
  if (isPostgresUrl(sourceUrl) || !isPostgresUrl(targetUrl)) {
    throw new Error("The source must be SQLite and the target PostgreSQL");
  }
  // libsql would create a missing file and report an empty database.
  const path = sourceUrl.match(/^file:(?:\/\/)?([^?]+)/)?.[1];
  if (path && !existsSync(path)) {
    throw new Error(`SQLite database not found: ${path}`);
  }

  const source = createClient({ url: sourceUrl });
  const columns = await source.execute("PRAGMA table_info(status_lists)");
  if (!columns.rows.some((column) => column.name === "meta")) {
    source.close();
    throw new Error(
      "The SQLite database is not up to date. Start the server on it once, then stop it and try again",
    );
  }

  const db = await openPostgres(targetUrl);
  // One read transaction, so all batches see the same data.
  const reader = await source.transaction("read");
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${statusListsTable} IN EXCLUSIVE MODE`);
      const existing = await tx.select().from(statusListsTable).limit(1);
      if (existing.length > 0) {
        throw new Error("The PostgreSQL database already has status lists");
      }

      let copied = 0;
      let afterId = "";
      for (;;) {
        const { rows } = await reader.execute({
          sql: "SELECT * FROM status_lists WHERE id > ? ORDER BY id LIMIT ?",
          args: [afterId, batchSize],
        });
        const batch = rows.map(toNewRow);
        const last = batch.at(-1);
        if (!last) {
          return copied;
        }

        await tx.insert(statusListsTable).values(batch);

        const written = await tx
          .select()
          .from(statusListsTable)
          .where(
            inArray(
              statusListsTable.id,
              batch.map((row) => row.id),
            ),
          );
        const expected = new Set(batch.map(fingerprint));
        if (
          written.length !== batch.length ||
          !written.every((row) => expected.has(fingerprint(row)))
        ) {
          throw new Error(`Copied rows differ, in the batch ending ${last.id}`);
        }

        copied += batch.length;
        afterId = last.id;
      }
    });
  } finally {
    reader.close();
    source.close();
    await db.$client.close();
  }
}
