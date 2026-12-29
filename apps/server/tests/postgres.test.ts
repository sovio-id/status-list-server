/**
 * PostgreSQL only: migrations, servers starting together, and the copy from
 * SQLite. Runs when TEST_DATABASE_URL is set. Each test gets its own database.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPostgresUrl } from "@status-list-server/db";
import { copySqliteToPostgres } from "@status-list-server/db/copy-to-postgres";
import { openPostgres } from "@status-list-server/db/postgres";
import { openSqlite } from "@status-list-server/db/sqlite";
import { SQL } from "bun";

const baseUrl = process.env.DATABASE_URL ?? "";

describe.skipIf(!isPostgresUrl(baseUrl))("PostgreSQL", () => {
  const dir = mkdtempSync(join(tmpdir(), "status-list-postgres-"));
  const name = `sls_test_tmp_${process.pid}`;
  const url = Object.assign(new URL(baseUrl), { pathname: `/${name}` }).href;
  let files = 0;
  let sqliteUrl = "";

  const admin = async (...statements: string[]) => {
    const client = new SQL(baseUrl, { max: 1 });
    for (const statement of statements) {
      await client.unsafe(statement);
    }
    await client.close();
  };
  const query = async (text: string) => {
    const client = new SQL(url, { max: 1 });
    try {
      return [...(await client.unsafe(text))];
    } finally {
      await client.close();
    }
  };
  const drop = `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`;

  beforeEach(async () => {
    await admin(drop, `CREATE DATABASE ${name}`);
    files += 1;
    sqliteUrl = `file:${join(dir, `${files}.db`)}`;
  });

  afterAll(async () => {
    await admin(drop);
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates the same columns as SQLite", async () => {
    await (await openPostgres(url)).$client.close();
    const columns = await query(
      `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_name = 'status_lists' ORDER BY ordinal_position`,
    );
    const date = "timestamp with time zone";
    expect(columns.map((c) => Object.values(c))).toEqual([
      ["id", "text", "NO", null],
      ["status_list", "text", "NO", null],
      ["format", "text", "NO", "'token'::text"],
      ["version", "integer", "NO", "0"],
      ["meta", "text", "YES", null],
      ["created_at", date, "NO", "now()"],
      ["updated_at", date, "NO", "now()"],
    ]);
  });

  it("migrates once when several servers start together", async () => {
    const opened = await Promise.all(
      Array.from({ length: 8 }, () => openPostgres(url)),
    );
    await Promise.all(opened.map((db) => db.$client.close()));
    const [row] = await query(
      "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
    );
    expect(row.n).toBe(1);
  });

  it("copies lists with the same version, dates and content", async () => {
    const db = await openSqlite(sqliteUrl);
    for (let i = 0; i < 7; i++) {
      await db.$client.execute({
        sql: "INSERT INTO status_lists VALUES (?, ?, 'token', ?, ?, 1700000000, 1700000100)",
        args: [`id-${i}`, `jwt "é" ${i}`, i * 3, i % 2 ? null : '{"a":1}'],
      });
    }
    // Written by the first version of the server: the date is quoted text.
    await db.$client.execute(
      `INSERT INTO status_lists (id, status_list, created_at, updated_at)
       VALUES ('old', 'jwt', '"2026-03-13T06:41:42.596Z"', 1700000000)`,
    );
    db.$client.close();

    expect(await copySqliteToPostgres(sqliteUrl, url, 3)).toBe(8);

    const rows = await query("SELECT * FROM status_lists ORDER BY id");
    expect(rows).toHaveLength(8);
    expect(rows[5]).toEqual({
      id: "id-5",
      status_list: 'jwt "é" 5',
      format: "token",
      version: 15,
      meta: null,
      created_at: new Date(1700000000000),
      updated_at: new Date(1700000100000),
    });
    expect(rows[7].created_at).toEqual(new Date("2026-03-13T06:41:42.596Z"));

    // A second run must not mix with, or overwrite, what is there.
    await expect(copySqliteToPostgres(sqliteUrl, url)).rejects.toThrow(
      "already has status lists",
    );
  });

  it("copies nothing when one row is bad", async () => {
    const db = await openSqlite(sqliteUrl);
    await db.$client.execute(
      "INSERT INTO status_lists (id, status_list) VALUES ('a', 'jwt')",
    );
    await db.$client.execute(
      "INSERT INTO status_lists (id, status_list, created_at) VALUES ('b', 'jwt', 'not a date')",
    );
    db.$client.close();

    await expect(copySqliteToPostgres(sqliteUrl, url, 1)).rejects.toThrow(
      "Status list b has an invalid date",
    );
    expect(await query("SELECT id FROM status_lists")).toEqual([]);
  });

  it("refuses a missing or outdated SQLite file", async () => {
    await await expect(copySqliteToPostgres(sqliteUrl, url)).rejects.toThrow(
      "not found",
    );
    const old = new Database(sqliteUrl.slice("file:".length));
    old.run("CREATE TABLE status_lists (id text, status_list text)");
    old.close();
    await await expect(copySqliteToPostgres(sqliteUrl, url)).rejects.toThrow(
      "not up to date",
    );
  });
});
