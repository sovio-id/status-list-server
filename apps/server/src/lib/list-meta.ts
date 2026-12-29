import {
  getStatusListsWithoutMeta,
  saveStatusListMeta,
} from "@status-list-server/db";
import { z } from "zod";
import {
  readStoredSubjectMeta,
  type SubjectMeta,
  shortestTtl,
} from "./bitstring-status-list";
import { MAX_STORED_LIST_BYTES } from "./limits";
import { readTokenStatusList, type TokenListMeta } from "./token-status-list";

/**
 * What GET and PATCH need from a stored list besides the payload itself:
 * the fields that cannot change after creation, and the cache lifetime.
 * It is worked out once, when the list is written, and stored with it, so
 * reading a list never decompresses it.
 */
export type ListMeta =
  | ({ format: "token" } & TokenListMeta)
  | { format: "bitstring"; subjects: SubjectMeta[]; ttlMs: number | null };

export type StoredRow = {
  id: string;
  format: string;
  version: number;
  status_list: string;
  meta: string | null;
};

const positive = z.number().positive();
const count = z.number().int().positive();

const listMetaSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("token"),
    bits: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]),
    entries: count,
    ttl: positive.optional(),
    exp: positive.optional(),
  }),
  z.object({
    format: z.literal("bitstring"),
    subjects: z
      .array(
        z.object({
          statusSize: count,
          purposes: z.array(z.string()).min(1),
          entries: count,
          messages: z.string(),
          ttl: count.optional(),
        }),
      )
      .min(1),
    ttlMs: count.nullable(),
  }),
]);

export const serializeListMeta = (meta: ListMeta): string =>
  JSON.stringify(meta);

/** The metadata saved with a row, or undefined if it has none that is valid. */
export const parseStoredMeta = (
  row: Pick<StoredRow, "format" | "meta">,
): ListMeta | undefined => {
  if (row.meta === null) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(row.meta);
  } catch {
    return undefined;
  }
  const result = listMetaSchema.safeParse(value);
  return result.success && result.data.format === row.format
    ? result.data
    : undefined;
};

export const bitstringListMeta = (subjects: SubjectMeta[]): ListMeta => ({
  format: "bitstring",
  subjects,
  ttlMs: shortestTtl(subjects),
});

/**
 * Works out the metadata by decoding the stored payload. Token lists get the
 * stored-list cap, since lists written before the request cap may be larger.
 */
const deriveListMeta = (row: StoredRow): ListMeta | undefined => {
  if (row.format === "token") {
    const meta = readTokenStatusList(row.status_list, MAX_STORED_LIST_BYTES);
    return meta === undefined ? undefined : { format: "token", ...meta };
  }

  if (row.format === "bitstring") {
    const subjects = readStoredSubjectMeta(row.status_list);
    return subjects === undefined ? undefined : bitstringListMeta(subjects);
  }

  return undefined;
};

/**
 * Returns the metadata of a stored row. Rows written before metadata was
 * stored are decoded once and their metadata saved, so later reads are a
 * JSON parse. Returns undefined when the payload cannot be read: corrupt, or
 * over MAX_STORED_LIST_BYTES (see the db:backfill-meta script).
 */
export const listMetaFor = async (
  row: StoredRow,
): Promise<ListMeta | undefined> => {
  const stored = parseStoredMeta(row);
  if (stored) {
    return stored;
  }

  const meta = deriveListMeta(row);
  if (meta) {
    try {
      await saveStatusListMeta(row.id, row.version, serializeListMeta(meta));
    } catch {
      // Saving is only an optimisation: the metadata is already known for
      // this request, and the next read tries again.
    }
  }
  return meta;
};

export type BackfillResult = {
  /** Rows whose metadata was worked out and saved. */
  updated: number;
  /** Rows whose payload cannot be read; GET serves them with no-store and
   * PATCH fails until they are fixed. */
  unreadable: { id: string; format: string }[];
};

/**
 * Saves metadata for every row that has none yet, and reports the rows
 * whose payload cannot be read under the current limits. Safe to run while
 * the server is serving: a row written meanwhile already has metadata.
 */
export const backfillListMeta = async (
  batchSize = 500,
): Promise<BackfillResult> => {
  const result: BackfillResult = { updated: 0, unreadable: [] };
  let afterId: string | undefined;

  for (;;) {
    const rows = await getStatusListsWithoutMeta(afterId, batchSize);
    for (const row of rows) {
      const meta = deriveListMeta(row);
      if (meta) {
        await saveStatusListMeta(row.id, row.version, serializeListMeta(meta));
        result.updated += 1;
      } else {
        result.unreadable.push({ id: row.id, format: row.format });
      }
    }
    if (rows.length < batchSize) {
      return result;
    }
    afterId = rows[rows.length - 1]?.id;
  }
};
