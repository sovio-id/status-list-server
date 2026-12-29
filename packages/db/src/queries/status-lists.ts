import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "../index";
import { statusListsTable } from "../schema";

export type StatusListFormat = "token" | "bitstring";

export type NewStatusList = {
  id: string;
  status_list: string;
  format: StatusListFormat;
  meta: string;
};

export async function insertStatusList(data: NewStatusList) {
  const rows = await db
    .insert(statusListsTable)
    .values({
      id: data.id,
      status_list: data.status_list,
      format: data.format,
      meta: data.meta,
    })
    .returning({ version: statusListsTable.version });

  return rows[0];
}

export async function getStatusListById(id: string) {
  const rows = await db
    .select()
    .from(statusListsTable)
    .where(eq(statusListsTable.id, id))
    .limit(1);
  return rows[0];
}

/**
 * Everything about a list except the list itself, which can be large and is
 * often not needed: the caller may only need the version or the metadata.
 */
export async function getStatusListHead(id: string) {
  const rows = await db
    .select({
      id: statusListsTable.id,
      format: statusListsTable.format,
      version: statusListsTable.version,
      meta: statusListsTable.meta,
      updated_at: statusListsTable.updated_at,
    })
    .from(statusListsTable)
    .where(eq(statusListsTable.id, id))
    .limit(1);
  return rows[0];
}

export async function statusListExists(id: string) {
  const rows = await db
    .select({ id: statusListsTable.id })
    .from(statusListsTable)
    .where(eq(statusListsTable.id, id))
    .limit(1);
  return rows.length > 0;
}

/**
 * Replaces the list and its metadata in one statement, so they always
 * describe the same version.
 */
export async function updateStatusList(
  id: string,
  statusList: string,
  meta: string,
  expectedVersion?: number,
) {
  const where =
    expectedVersion === undefined
      ? eq(statusListsTable.id, id)
      : and(
          eq(statusListsTable.id, id),
          eq(statusListsTable.version, expectedVersion),
        );

  const rows = await db
    .update(statusListsTable)
    .set({
      status_list: statusList,
      meta,
      version: sql`${statusListsTable.version} + 1`,
    })
    .where(where)
    .returning({ version: statusListsTable.version });

  return rows[0];
}

/**
 * Stores metadata for a row written before the meta column existed. Applies
 * only while the row is still at `version`, so it never overwrites the
 * metadata of a newer write. The list is unchanged, so neither `version`
 * (the ETag) nor `updated_at` moves.
 */
export async function saveStatusListMeta(
  id: string,
  version: number,
  meta: string,
) {
  await db
    .update(statusListsTable)
    .set({ meta, updated_at: sql`${statusListsTable.updated_at}` })
    .where(
      and(eq(statusListsTable.id, id), eq(statusListsTable.version, version)),
    );
}

/** One page, in id order, of the rows that have no stored metadata yet. */
export async function getStatusListsWithoutMeta(
  afterId: string | undefined,
  limit: number,
) {
  return db
    .select()
    .from(statusListsTable)
    .where(
      afterId === undefined
        ? isNull(statusListsTable.meta)
        : and(isNull(statusListsTable.meta), gt(statusListsTable.id, afterId)),
    )
    .orderBy(asc(statusListsTable.id))
    .limit(limit);
}
