import { MAX_CACHED_BYTES } from "./limits";

/** The columns that change on every write of a list. */
type Revision = { version: number; updated_at: Date };

type Entry = {
  version: number;
  updatedAt: number;
  body: Uint8Array<ArrayBuffer>;
};

/**
 * Keeps recently read lists in memory, so the database does not have to send
 * a list that has not changed. It never decides on its own that an entry is
 * current: the caller first reads the row's version and updated_at from the
 * database, so a new revocation is visible at once, also when another server
 * wrote it. updated_at is compared as well because a restored backup can
 * reach the same version again with a different list.
 *
 * When full, the entries used longest ago are dropped.
 */
export class ListCache {
  readonly #entries = new Map<string, Entry>();
  readonly #maxBytes: number;
  #bytes = 0;

  constructor(maxBytes: number = MAX_CACHED_BYTES) {
    this.#maxBytes = maxBytes;
  }

  get bytes(): number {
    return this.#bytes;
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  get(id: string, revision: Revision): Uint8Array<ArrayBuffer> | undefined {
    const entry = this.#entries.get(id);
    if (
      entry?.version !== revision.version ||
      entry.updatedAt !== revision.updated_at.getTime()
    ) {
      return undefined;
    }
    // A Map keeps insertion order, so this makes it the most recent one.
    this.#entries.delete(id);
    this.#entries.set(id, entry);
    return entry.body;
  }

  set(id: string, revision: Revision, body: Uint8Array<ArrayBuffer>): void {
    this.#delete(id);
    if (body.byteLength > this.#maxBytes) {
      return;
    }
    this.#entries.set(id, {
      version: revision.version,
      updatedAt: revision.updated_at.getTime(),
      body,
    });
    this.#bytes += body.byteLength;
    for (const oldest of this.#entries.keys()) {
      if (this.#bytes <= this.#maxBytes) {
        break;
      }
      this.#delete(oldest);
    }
  }

  clear(): void {
    this.#entries.clear();
    this.#bytes = 0;
  }

  #delete(id: string): void {
    const entry = this.#entries.get(id);
    if (entry) {
      this.#entries.delete(id);
      this.#bytes -= entry.body.byteLength;
    }
  }
}

export const listCache = new ListCache();
