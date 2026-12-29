/**
 * SQLite only; see postgres.test.ts for PostgreSQL.
 *
 * Checks that the drizzle migrations build the expected schema from an empty
 * database, and that running them again on an existing database is a no-op.
 */

import { afterAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { db, isPostgresUrl } from "@status-list-server/db";

const EXPECTED_COLUMNS = [
  { name: "id", type: "TEXT", notnull: 1, pk: 1, dflt: null },
  { name: "status_list", type: "TEXT", notnull: 1, pk: 0, dflt: null },
  { name: "format", type: "TEXT", notnull: 1, pk: 0, dflt: "'token'" },
  { name: "version", type: "INTEGER", notnull: 1, pk: 0, dflt: "0" },
  { name: "meta", type: "TEXT", notnull: 0, pk: 0, dflt: null },
  {
    name: "created_at",
    type: "INTEGER",
    notnull: 1,
    pk: 0,
    dflt: "unixepoch()",
  },
  {
    name: "updated_at",
    type: "INTEGER",
    notnull: 1,
    pk: 0,
    dflt: "unixepoch()",
  },
];

// Every migration listed in drizzle's journal must be applied.
const MIGRATION_COUNT = (
  JSON.parse(
    readFileSync(
      new URL(
        "../../../packages/db/src/migrations/sqlite/meta/_journal.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { entries: unknown[] }
).entries.length;

const describeSqlite = describe.skipIf(
  isPostgresUrl(process.env.DATABASE_URL ?? ""),
);

describeSqlite("migrations on the in-memory test database", () => {
  it("creates the status_lists table", async () => {
    const info = await db.$client.execute("PRAGMA table_info(status_lists)");
    expect(
      info.rows.map((r) => ({
        name: r.name,
        type: r.type,
        notnull: Number(r.notnull),
        pk: Number(r.pk),
        dflt: r.dflt_value,
      })),
    ).toEqual(EXPECTED_COLUMNS);
  });

  it("records every migration in the drizzle journal", async () => {
    const res = await db.$client.execute(
      "SELECT count(*) AS n FROM __drizzle_migrations",
    );
    expect(MIGRATION_COUNT).toBeGreaterThan(0);
    expect(Number(res.rows[0]?.n)).toBe(MIGRATION_COUNT);
  });
});

describeSqlite("migrations on a database file", () => {
  const dir = mkdtempSync(join(tmpdir(), "status-list-migrations-"));
  const dbIndex = fileURLToPath(
    new URL("../../../packages/db/src/index.ts", import.meta.url),
  );

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // Each run is a fresh process, so the module-level migrate() runs again.
  const run = (code: string) =>
    JSON.parse(
      execFileSync(
        "bun",
        [
          "-e",
          `const { db } = await import(${JSON.stringify(dbIndex)}); ${code}`,
        ],
        {
          cwd: dir,
          env: {
            ...process.env,
            DATABASE_URL: `file:${join(dir, "test.db")}`,
            API_KEY: "k",
            PORT: "3999",
          },
          encoding: "utf8",
        },
      ),
    );

  it("migrates an empty file and is idempotent on re-run", () => {
    const first = run(`
      await db.$client.execute("INSERT INTO status_lists (id, status_list) VALUES ('a', 'jwt')");
      const t = await db.$client.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
      console.log(JSON.stringify(t.rows.map((r) => r.name)));
    `);
    expect(first).toEqual(
      expect.arrayContaining(["__drizzle_migrations", "status_lists"]),
    );

    const second = run(`
      const m = await db.$client.execute("SELECT count(*) AS n FROM __drizzle_migrations");
      const r = await db.$client.execute("SELECT id, status_list, format, version, typeof(created_at) AS t FROM status_lists");
      console.log(JSON.stringify({ migrations: Number(m.rows[0].n), rows: r.rows.map((x) => [x.id, x.status_list, x.format, Number(x.version), x.t]) }));
    `);
    expect(second).toEqual({
      migrations: MIGRATION_COUNT,
      rows: [["a", "jwt", "token", 0, "integer"]],
    });
  });
});
