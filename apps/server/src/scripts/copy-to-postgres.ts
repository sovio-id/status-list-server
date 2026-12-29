/**
 * Copies all status lists from SQLite to an empty PostgreSQL database. Stop
 * the server first: a write made during the copy would be lost.
 *
 *   SOURCE_DATABASE_URL=file:/path/to/status-list.db \
 *   DATABASE_URL=postgres://user:password@host:5432/status_list \
 *   bun run db:copy-to-postgres                   (from the repository)
 *   bun dist/copy-to-postgres.mjs                 (in the Docker image)
 */
import "dotenv/config";
import { copySqliteToPostgres } from "@status-list-server/db/copy-to-postgres";

const { SOURCE_DATABASE_URL, DATABASE_URL } = process.env;

if (!SOURCE_DATABASE_URL || !DATABASE_URL) {
  console.error(
    "Set SOURCE_DATABASE_URL (SQLite) and DATABASE_URL (PostgreSQL)",
  );
  process.exit(1);
}

try {
  const copied = await copySqliteToPostgres(SOURCE_DATABASE_URL, DATABASE_URL);
  console.log(`Copied ${copied} status list(s) to PostgreSQL.`);
} catch (error) {
  console.error("Nothing was copied.", error);
  process.exit(1);
}

process.exit(0);
