import { beforeEach, describe, expect, it } from "bun:test";
import { db, statusListsTable } from "@status-list-server/db";
import { app } from "../src/index";
import { ListCache, listCache } from "../src/lib/list-cache";
import {
  clearDb,
  createTestStatusListJwt,
  insertLegacyRow,
  readRow,
} from "./helpers";

const ID = "550e8400-e29b-41d4-a716-446655440000";
const LIST_A = createTestStatusListJwt();
const LIST_B = `${LIST_A}B`;
const LIST_C = `${LIST_A}C`;
const headers = {
  "x-api-key": "test-api-key",
  "content-type": "application/json",
};

const create = (jwt: string) =>
  app.request("/status-lists", {
    method: "POST",
    headers,
    body: JSON.stringify({ id: ID, jwt }),
  });
const update = (jwt: string, version: number) =>
  app.request(`/status-lists/${ID}`, {
    method: "PATCH",
    headers: { ...headers, "if-match": `"${version}"` },
    body: JSON.stringify({ jwt }),
  });
const get = (extra: Record<string, string> = {}) =>
  app.request(`/status-lists/${ID}`, { headers: extra });

/**
 * Changes the only row in the table behind the server's back, like another
 * server would.
 */
const writeElsewhere = (
  values: Partial<typeof statusListsTable.$inferInsert>,
) => db.update(statusListsTable).set(values);

beforeEach(async () => {
  await clearDb();
});

describe("reading through the cache", () => {
  it("answers the same from the database and from memory", async () => {
    await create(LIST_A);
    const first = await get();
    expect(listCache.has(ID)).toBe(true);
    const second = await get();

    expect(second.status).toBe(200);
    expect(await second.text()).toBe(LIST_A);
    expect(await first.text()).toBe(LIST_A);
    expect([...second.headers]).toEqual([...first.headers]);
  });

  it("really uses the copy in memory", async () => {
    await create(LIST_A);
    await get();
    // Not possible through the API: the list changes, its revision does not.
    await writeElsewhere({
      status_list: LIST_B,
      updated_at: (await readRow(ID))?.updated_at,
    });
    expect(await (await get()).text()).toBe(LIST_A);
  });

  it("shows an update at once", async () => {
    await create(LIST_A);
    await get();
    await update(LIST_B, 0);
    const res = await get();
    expect(await res.text()).toBe(LIST_B);
    expect(res.headers.get("etag")).toBe('"1"');
  });

  it("shows an update made by another server at once", async () => {
    await create(LIST_A);
    await get();
    await writeElsewhere({ status_list: LIST_B, version: 1 });
    const res = await get();
    expect(await res.text()).toBe(LIST_B);
    expect(res.headers.get("etag")).toBe('"1"');
  });

  it("does not trust the version alone", async () => {
    await create(LIST_A);
    await get();
    // A restored backup that reached the same version again.
    await writeElsewhere({
      status_list: LIST_C,
      updated_at: new Date(Date.now() + 60_000),
    });
    expect(await (await get()).text()).toBe(LIST_C);
  });

  it("answers 404 for a list that was deleted", async () => {
    await create(LIST_A);
    await get();
    await db.delete(statusListsTable);
    expect((await get()).status).toBe(404);
    expect((await get({ "if-none-match": '"0"' })).status).toBe(404);
  });
});

describe("answering without reading the list", () => {
  it("answers 304 and does not load the list", async () => {
    await create(LIST_A);
    const res = await get({ "if-none-match": '"0"' });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(listCache.has(ID)).toBe(false);
  });

  it("sends the list when If-None-Match has an old version", async () => {
    await create(LIST_A);
    await update(LIST_B, 0);
    const res = await get({ "if-none-match": '"0"' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(LIST_B);
  });

  it("still updates and answers 304 for a row without metadata", async () => {
    await insertLegacyRow({ id: ID, status_list: LIST_A, format: "token" });
    expect((await get({ "if-none-match": '"0"' })).status).toBe(304);
    expect((await readRow(ID))?.meta).not.toBeNull();

    await writeElsewhere({ meta: null });
    expect((await update(LIST_B, 0)).status).toBe(200);
    expect(await (await get()).text()).toBe(LIST_B);
  });
});

describe("ListCache", () => {
  const revision = { version: 0, updated_at: new Date(0) };
  const bytes = (size: number) => new Uint8Array(size);

  it("drops the lists used longest ago when it is full", () => {
    const cache = new ListCache(30);
    cache.set("a", revision, bytes(10));
    cache.set("b", revision, bytes(10));
    cache.set("c", revision, bytes(10));
    cache.get("a", revision);
    cache.set("d", revision, bytes(15));
    expect(["a", "b", "c", "d"].filter((id) => cache.has(id))).toEqual([
      "a",
      "d",
    ]);
    expect(cache.bytes).toBe(25);
  });

  it("counts a replaced list once", () => {
    const cache = new ListCache(30);
    cache.set("a", revision, bytes(20));
    cache.set("a", revision, bytes(25));
    expect(cache.bytes).toBe(25);
  });

  it("does not keep a list larger than the limit", () => {
    const cache = new ListCache(30);
    cache.set("a", revision, bytes(10));
    cache.set("b", revision, bytes(31));
    expect(cache.has("b")).toBe(false);
    expect(cache.has("a")).toBe(true);
  });
});
