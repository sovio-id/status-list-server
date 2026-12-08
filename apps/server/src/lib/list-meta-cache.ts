import {
  readStoredSubjectMeta,
  type SubjectMeta,
  shortestTtl,
} from "./bitstring-status-list";
import { readTokenStatusList, type TokenListMeta } from "./token-status-list";

/**
 * What GET and PATCH need from a stored list besides the payload itself:
 * the fields that cannot change after creation, and the cache lifetime.
 */
export type ListMeta =
  | ({ format: "token" } & TokenListMeta)
  | { format: "bitstring"; subjects: SubjectMeta[]; ttlMs: number | null };

export type StoredRow = {
  id: string;
  format: string;
  version: number;
  created_at: Date;
  status_list: string;
};

const MAX_ENTRIES = 10_000;

// One entry per list id. `version` goes up on every write, so an entry is
// reused only for the exact stored version it was read from. created_at and
// the payload length also go into the key, so a row that is deleted and
// recreated out of band (back at version 0) is not served stale metadata.
// The API never deletes a list, and list ids must not be reused.
const cache = new Map<string, { key: string; meta: ListMeta }>();

const entryKey = (row: Omit<StoredRow, "format">) =>
  `${row.version}:${row.created_at.getTime()}:${row.status_list.length}`;

const deriveListMeta = (row: StoredRow): ListMeta | undefined => {
  if (row.format === "token") {
    const meta = readTokenStatusList(row.status_list);
    return meta === undefined ? undefined : { format: "token", ...meta };
  }

  if (row.format === "bitstring") {
    const subjects = readStoredSubjectMeta(row.status_list);
    return subjects === undefined ? undefined : bitstringListMeta(subjects);
  }

  return undefined;
};

export const bitstringListMeta = (subjects: SubjectMeta[]): ListMeta => ({
  format: "bitstring",
  subjects,
  ttlMs: shortestTtl(subjects),
});

const store = (id: string, key: string, meta: ListMeta) => {
  cache.delete(id);
  cache.set(id, { key, meta });
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
};

/**
 * Returns the metadata of a stored row, decoding the payload only the first
 * time this process sees that version of the row. Returns undefined when
 * the stored payload cannot be read.
 */
export const listMetaFor = (row: StoredRow): ListMeta | undefined => {
  const key = entryKey(row);
  const hit = cache.get(row.id);

  if (hit?.key === key) {
    // Move to the back so the least recently used entry is evicted first.
    store(row.id, key, hit.meta);
    return hit.meta;
  }

  cache.delete(row.id);
  const meta = deriveListMeta(row);
  if (meta) {
    store(row.id, key, meta);
  }
  return meta;
};

/**
 * Records the metadata of a payload this process just wrote, which it has
 * already decoded, so the next request for that version does not decode the
 * stored payload again.
 */
export const rememberListMeta = (
  row: Omit<StoredRow, "format">,
  meta: ListMeta,
) => store(row.id, entryKey(row), meta);

export const clearListMetaCache = () => cache.clear();
