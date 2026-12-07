import {
  readStoredSubjectMeta,
  type SubjectMeta,
  shortestTtl,
} from "./bitstring-status-list";
import { readTokenStatusListBits } from "./token-status-list";

/**
 * What GET and PATCH need from a stored list besides the payload itself:
 * the fields that cannot change after creation, and the cache lifetime.
 */
export type ListMeta =
  | { format: "token"; bits: number }
  | { format: "bitstring"; subjects: SubjectMeta[]; ttlMs: number | null };

type StoredRow = {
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
const cache = new Map<string, { key: string; meta: ListMeta }>();

const entryKey = (row: StoredRow) =>
  `${row.version}:${row.created_at.getTime()}:${row.status_list.length}`;

const deriveListMeta = (row: StoredRow): ListMeta | undefined => {
  if (row.format === "token") {
    const bits = readTokenStatusListBits(row.status_list);
    return bits === undefined ? undefined : { format: "token", bits };
  }

  if (row.format === "bitstring") {
    const subjects = readStoredSubjectMeta(row.status_list);
    return subjects === undefined
      ? undefined
      : { format: "bitstring", subjects, ttlMs: shortestTtl(subjects) };
  }

  return undefined;
};

/**
 * Returns the metadata of a stored row, parsing the payload only the first
 * time this process sees that version of the row. Returns undefined when
 * the stored payload cannot be read.
 */
export const listMetaFor = (row: StoredRow): ListMeta | undefined => {
  const key = entryKey(row);
  const hit = cache.get(row.id);

  if (hit?.key === key) {
    // Move to the back so the least recently used entry is evicted first.
    cache.delete(row.id);
    cache.set(row.id, hit);
    return hit.meta;
  }

  const meta = deriveListMeta(row);
  cache.delete(row.id);
  if (meta) {
    cache.set(row.id, { key, meta });
    if (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
  }
  return meta;
};

export const clearListMetaCache = () => cache.clear();
