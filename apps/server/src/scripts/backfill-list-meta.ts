/**
 * Saves the metadata of every status list written before metadata was
 * stored with each row, and lists the rows that cannot be read under the
 * stored-list decompression limit (MAX_STORED_LIST_BYTES). Run it once
 * after deploying, with the server's environment:
 *
 *   bun run db:backfill-meta                      (from the repository)
 *   bun dist/backfill-list-meta.mjs               (in the Docker image)
 *
 * The server also backfills a row the first time it reads it, so this is
 * not required for correctness: it does the work up front and is the check
 * for lists that are too large. It exits with status 1 if any row cannot
 * be read.
 */
import { backfillListMeta } from "../lib/list-meta";

const result = await backfillListMeta();

console.log(`Saved metadata for ${result.updated} status list(s).`);

if (result.unreadable.length > 0) {
  console.error(
    `${result.unreadable.length} status list(s) cannot be read (corrupt, or over the stored-list decompression limit). GET serves them with Cache-Control: no-store and PATCH fails for them:`,
  );
  for (const row of result.unreadable) {
    console.error(`  ${row.id} (${row.format})`);
  }
  process.exit(1);
}

process.exit(0);
