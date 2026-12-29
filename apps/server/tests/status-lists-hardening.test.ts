import { beforeEach, describe, expect, it } from "bun:test";
import { deflateSync } from "node:zlib";
import { updateStatusList } from "@status-list-server/db";
import { app } from "../src/index";
import { backfillListMeta } from "../src/lib/list-meta";
import {
  clearDb,
  createTestBitstringCredential,
  createTestStatusListJwt,
  encodedListOfBytes,
  insertLegacyRow,
  readRow,
} from "./helpers";

const TEST_UUID = "00000000-0000-4000-8000-000000000201";
const API_KEY = "test-api-key";
const AUTH = { "x-api-key": API_KEY };

const request = (
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Request("http://localhost", {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const create = (body: unknown, headers: Record<string, string> = AUTH) =>
  app.request("/status-lists", request("POST", body, headers));

const currentEtag = async () =>
  (await app.request(`/status-lists/${TEST_UUID}`)).headers.get("etag");

// Sends the list's current ETag in If-Match, as a real client does after
// reading the list, unless the test sets If-Match (or omits it on purpose
// with `withoutIfMatch`).
const update = async (
  body: unknown,
  headers: Record<string, string> = AUTH,
) => {
  const sendsIfMatch = Object.keys(headers).some(
    (name) => name.toLowerCase() === "if-match",
  );
  const etag = sendsIfMatch ? null : await currentEtag();
  return app.request(
    `/status-lists/${TEST_UUID}`,
    request("PATCH", body, etag ? { ...headers, "if-match": etag } : headers),
  );
};

const withoutIfMatch = (
  body: unknown,
  headers: Record<string, string> = AUTH,
) => app.request(`/status-lists/${TEST_UUID}`, request("PATCH", body, headers));

const issueMessages = async (res: Response): Promise<string> => {
  const body = (await res.json()) as { error: { message: string }[] };
  return body.error.map((issue) => issue.message).join("\n");
};

const jwtWithList = (lst: string, bits = 1, claims: object = {}) => {
  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "ES256", typ: "statuslist+jwt" })}.${encode({
    status_list: { bits, lst },
    ...claims,
  })}.sig`;
};

const tokenListOfBytes = (bytes: number, claims: object = {}) =>
  jwtWithList(
    deflateSync(Buffer.alloc(bytes)).toString("base64url"),
    1,
    claims,
  );

const MIB = 1024 * 1024;

beforeEach(async () => {
  await clearDb();
});

it("rejects a JWT with a NUL character, which PostgreSQL cannot store", async () => {
  const jwt = `${createTestStatusListJwt()}\0`;
  const res = await create({ id: TEST_UUID, jwt });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "Invalid status list JWT" });
});

describe("decompression limits", () => {
  it("rejects an encodedList that expands past the cap", async () => {
    const vc = createTestBitstringCredential(
      {},
      { encodedList: encodedListOfBytes(4 * 1024 * 1024) },
    );
    const res = await create({ id: TEST_UUID, vc });
    expect(res.status).toBe(400);
    expect(await issueMessages(res)).toContain("decompresses to more than");
  });

  it("rejects a token list that expands past the cap", async () => {
    const lst = deflateSync(Buffer.alloc(4 * 1024 * 1024)).toString(
      "base64url",
    );
    const res = await create({ id: TEST_UUID, jwt: jwtWithList(lst) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid status list JWT" });
  });

  const oversizedBody = JSON.stringify({
    id: TEST_UUID,
    jwt: "x".repeat(3 * 1024 * 1024),
  });

  it("rejects a request body over the size limit with 413", async () => {
    const res = await create(oversizedBody, {
      ...AUTH,
      "content-length": String(Buffer.byteLength(oversizedBody)),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Request body too large" });
  });

  it("stops reading an oversized body sent without Content-Length", async () => {
    // Hono cuts the stream at the cap; the JSON validator then fails first.
    // The route keeps this hono 4 response on hono 5.
    const res = await create(oversizedBody);
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Malformed JSON in request body");
  });
});

describe("bitstring validation", () => {
  it("counts entries, not bits, when statusSize is greater than 1", async () => {
    const tooShort = createTestBitstringCredential({}, { statusSize: 2 });
    const short = await create({ id: TEST_UUID, vc: tooShort });
    expect(short.status).toBe(400);
    expect(await issueMessages(short)).toContain("at least 131072 entries");

    const longEnough = createTestBitstringCredential(
      {},
      { statusSize: 2, encodedList: encodedListOfBytes(32768) },
    );
    expect((await create({ id: TEST_UUID, vc: longEnough })).status).toBe(201);
  });

  it("accepts statusPurpose as an array of strings", async () => {
    const vc = createTestBitstringCredential(
      {},
      { statusPurpose: ["revocation", "suspension"] },
    );
    expect((await create({ id: TEST_UUID, vc })).status).toBe(201);
  });

  it("accepts a message list without statusSize or statusMessages", async () => {
    // Bitstring Status List v1.0 section 2.1 puts them on each credential's
    // BitstringStatusListEntry, not on the list.
    const withoutThem = createTestBitstringCredential(
      {},
      { statusPurpose: "message" },
    );
    expect((await create({ id: TEST_UUID, vc: withoutThem })).status).toBe(201);
    await clearDb();

    const complete = createTestBitstringCredential(
      {},
      {
        statusPurpose: "message",
        statusSize: 2,
        encodedList: encodedListOfBytes(32768),
        statusMessages: [
          { status: "0x0", message: "valid" },
          { status: "0x1", message: "pending review" },
        ],
      },
    );
    expect((await create({ id: TEST_UUID, vc: complete })).status).toBe(201);
  });

  it("validates every credentialSubject in an array", async () => {
    const vc = createTestBitstringCredential();
    const valid = vc.credentialSubject;
    const res = await create({
      id: TEST_UUID,
      vc: {
        ...vc,
        credentialSubject: [valid, { ...valid, encodedList: "uH4sIA" }],
      },
    });
    expect(res.status).toBe(400);
  });

  it("rejects a PATCH that changes statusPurpose", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    const res = await update({
      vc: createTestBitstringCredential({}, { statusPurpose: "suspension" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "statusPurpose cannot be changed after creation",
    });
  });

  it("returns 500 instead of skipping checks when the stored list is unreadable", async () => {
    await insertLegacyRow({
      id: TEST_UUID,
      status_list: "not json",
      format: "bitstring",
    });
    const res = await update({ vc: createTestBitstringCredential() });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Stored status list is invalid",
    });
  });
});

describe("If-Match", () => {
  beforeEach(async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
  });

  const vc = () => createTestBitstringCredential();

  it("never matches a weak ETag", async () => {
    const res = await update({ vc: vc() }, { ...AUTH, "if-match": 'W/"0"' });
    expect(res.status).toBe(412);
  });

  it("requires If-Match with 428", async () => {
    const res = await withoutIfMatch({ vc: vc() });
    expect(res.status).toBe(428);
    expect(await res.json()).toEqual({
      error: "If-Match with the ETag of the status list you read is required",
    });
  });

  it("does not accept * in place of the ETag", async () => {
    const res = await update({ vc: vc() }, { ...AUTH, "if-match": "*" });
    expect(res.status).toBe(428);
  });

  it("still returns 404 for a missing list without If-Match", async () => {
    const res = await app.request(
      "/status-lists/00000000-0000-4000-8000-000000000299",
      request("PATCH", { vc: vc() }, AUTH),
    );
    expect(res.status).toBe(404);
  });

  it("updates with the current ETag and returns the next one", async () => {
    const res = await update({ vc: vc() }, { ...AUTH, "if-match": '"0"' });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"1"');
  });

  it("accepts a list of ETags when one matches", async () => {
    const res = await update(
      { vc: vc() },
      { ...AUTH, "if-match": '"7", W/"0", "0"' },
    );
    expect(res.status).toBe(200);
  });

  it("rejects a write based on a version that is no longer current", async () => {
    expect((await update({ vc: vc() })).status).toBe(200);
    const res = await update({ vc: vc() }, { ...AUTH, "if-match": '"0"' });
    expect(res.status).toBe(412);
  });
});

describe("POST response", () => {
  it("returns ETag and Location", async () => {
    const res = await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential(),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(res.headers.get("location")).toBe(`/status-lists/${TEST_UUID}`);
  });

  it("returns 409 for a duplicate id", async () => {
    await create({ id: TEST_UUID, jwt: createTestStatusListJwt() });
    const res = await create({ id: TEST_UUID, jwt: createTestStatusListJwt() });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Status list already exists" });
  });
});

describe("GET caching", () => {
  it("derives Cache-Control from ttl", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("uses no-store when ttl is absent", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("stored metadata", () => {
  const get = () => app.request(`/status-lists/${TEST_UUID}`);
  const cacheControl = async () => (await get()).headers.get("cache-control");

  it("is saved with the list on POST and PATCH", async () => {
    await create({
      id: TEST_UUID,
      jwt: tokenListOfBytes(16384, { ttl: 600 }),
    });
    expect(JSON.parse((await readRow(TEST_UUID))?.meta ?? "null")).toEqual({
      format: "token",
      bits: 1,
      entries: 131072,
      ttl: 600,
    });

    await update({ jwt: tokenListOfBytes(16384, { ttl: 60 }) });
    expect(
      JSON.parse((await readRow(TEST_UUID))?.meta ?? "null"),
    ).toMatchObject({ ttl: 60 });
  });

  it("picks up a new ttl after an update", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    expect(await cacheControl()).toBe("public, max-age=300");

    await update({ vc: createTestBitstringCredential({}, { ttl: 60000 }) });
    expect(await cacheControl()).toBe("public, max-age=60");
  });

  it("is read on GET without decoding the list", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    // A payload that cannot be decoded: GET can only get the ttl from meta.
    const row = await readRow(TEST_UUID);
    await updateStatusList(TEST_UUID, "not json", row?.meta ?? "");

    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("is read on PATCH to enforce immutable fields", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    const res = await update({
      vc: createTestBitstringCredential({}, { statusPurpose: "suspension" }),
    });
    expect(res.status).toBe(400);
  });

  it("is worked out and saved on the first GET of a row written before it existed", async () => {
    await insertLegacyRow({
      id: TEST_UUID,
      status_list: tokenListOfBytes(16384, { ttl: 600 }),
      format: "token",
    });

    const res = await get();
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    // Saving metadata does not change the list, so the ETag stays.
    expect(res.headers.get("etag")).toBe('"0"');

    const row = await readRow(TEST_UUID);
    expect(row?.version).toBe(0);
    expect(JSON.parse(row?.meta ?? "null")).toMatchObject({
      format: "token",
      entries: 131072,
    });
  });

  it("is worked out on PATCH of a row written before it existed", async () => {
    await insertLegacyRow({
      id: TEST_UUID,
      status_list: tokenListOfBytes(16384),
      format: "token",
    });

    const shorter = await update({ jwt: tokenListOfBytes(8192) });
    expect(shorter.status).toBe(400);

    const res = await update({ jwt: tokenListOfBytes(16384) });
    expect(res.status).toBe(200);
  });

  it("is ignored when it does not match the row's format", async () => {
    await create({ id: TEST_UUID, jwt: tokenListOfBytes(16384, { ttl: 600 }) });
    const row = await readRow(TEST_UUID);
    await updateStatusList(
      TEST_UUID,
      row?.status_list ?? "",
      JSON.stringify({ format: "bitstring" }),
    );

    expect(await cacheControl()).toBe("public, max-age=600");
  });
});

describe("token lists stored before the size limit", () => {
  // Written before MAX_DECOMPRESSED_LIST_BYTES existed: larger than a new
  // list may be.
  const oversized = () =>
    insertLegacyRow({
      id: TEST_UUID,
      status_list: tokenListOfBytes(MIB + 1, { ttl: 600 }),
      format: "token",
    });

  it("are served on GET with caching, and their metadata saved", async () => {
    await oversized();
    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=600");
    expect(
      JSON.parse((await readRow(TEST_UUID))?.meta ?? "null"),
    ).toMatchObject({ format: "token", entries: (MIB + 1) * 8 });
  });

  it("can be updated with a list of the same length", async () => {
    await oversized();
    const res = await update({ jwt: tokenListOfBytes(MIB + 1) });
    expect(res.status).toBe(200);
  });

  it("cannot grow or shrink", async () => {
    await oversized();
    expect((await update({ jwt: tokenListOfBytes(MIB + 2) })).status).toBe(400);
    expect((await update({ jwt: tokenListOfBytes(16384) })).status).toBe(400);
  });

  it("does not raise the limit for new lists", async () => {
    const res = await create({ id: TEST_UUID, jwt: tokenListOfBytes(MIB + 1) });
    expect(res.status).toBe(400);
  });
});

describe("rows that cannot be read", () => {
  const corrupt = () =>
    insertLegacyRow({
      id: TEST_UUID,
      status_list: "not-a.status-list.jwt",
      format: "token",
    });

  it("are still served on GET, without caching", async () => {
    await corrupt();
    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await readRow(TEST_UUID))?.meta).toBeNull();
  });

  it("fail PATCH with 500 rather than skipping the immutability checks", async () => {
    await corrupt();
    const res = await update({ jwt: tokenListOfBytes(16384) });
    expect(res.status).toBe(500);
  });
});

describe("backfillListMeta", () => {
  const ids = [1, 2, 3, 4].map(
    (n) => `00000000-0000-4000-8000-00000000030${n}`,
  );

  it("saves metadata for legacy rows and reports the unreadable ones", async () => {
    await insertLegacyRow({
      id: ids[0] as string,
      status_list: tokenListOfBytes(16384),
      format: "token",
    });
    await insertLegacyRow({
      id: ids[1] as string,
      status_list: JSON.stringify(createTestBitstringCredential()),
      format: "bitstring",
    });
    await insertLegacyRow({
      id: ids[2] as string,
      status_list: "not-a.status-list.jwt",
      format: "token",
    });
    // Written through the API: already has metadata, left alone.
    await app.request(
      "/status-lists",
      request("POST", { id: ids[3], jwt: tokenListOfBytes(16384) }, AUTH),
    );

    // A batch size of 1 also checks that paging moves past unreadable rows.
    const result = await backfillListMeta(1);

    expect(result).toEqual({
      updated: 2,
      unreadable: [{ id: ids[2] as string, format: "token" }],
    });
    expect((await readRow(ids[0] as string))?.meta).not.toBeNull();
    expect(
      JSON.parse((await readRow(ids[1] as string))?.meta ?? "null"),
    ).toMatchObject({ format: "bitstring", ttlMs: null });
    expect((await readRow(ids[2] as string))?.meta).toBeNull();
    expect((await backfillListMeta()).updated).toBe(0);
  });
});

describe("subject limits", () => {
  const subject = (bytes: number) =>
    createTestBitstringCredential(
      {},
      { encodedList: encodedListOfBytes(bytes) },
    ).credentialSubject;

  it("rejects more credentialSubject entries than the limit", async () => {
    const vc = {
      ...createTestBitstringCredential(),
      credentialSubject: Array.from({ length: 9 }, () => subject(16384)),
    };
    const res = await create({ id: TEST_UUID, vc });
    expect(res.status).toBe(400);
  });

  it("caps the bytes decompressed across all subjects of one request", async () => {
    const vc = {
      ...createTestBitstringCredential(),
      credentialSubject: Array.from({ length: 5 }, () => subject(MIB)),
    };
    const res = await create({ id: TEST_UUID, vc });
    expect(res.status).toBe(400);
    expect(await issueMessages(res)).toContain("in total");
  });

  it("accepts several subjects within the total", async () => {
    const vc = {
      ...createTestBitstringCredential(),
      credentialSubject: Array.from({ length: 4 }, () => subject(MIB)),
    };
    expect((await create({ id: TEST_UUID, vc })).status).toBe(201);
  });
});

describe("list length cannot change", () => {
  it("rejects a bitstring PATCH with a shorter list", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential(
        {},
        { encodedList: encodedListOfBytes(32768) },
      ),
    });
    const res = await update({ vc: createTestBitstringCredential() });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        "number of entries in encodedList cannot be changed after creation",
    });
  });

  it("rejects a bitstring PATCH with a longer list", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    const res = await update({
      vc: createTestBitstringCredential(
        {},
        { encodedList: encodedListOfBytes(32768) },
      ),
    });
    expect(res.status).toBe(400);
  });

  it("checks the length against a list this process updated", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    expect((await update({ vc: createTestBitstringCredential() })).status).toBe(
      200,
    );
    const res = await update({
      vc: createTestBitstringCredential(
        {},
        { encodedList: encodedListOfBytes(32768) },
      ),
    });
    expect(res.status).toBe(400);
  });

  it("checks the length of a list read back from the database", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    await clearDb();
    await insertLegacyRow({
      id: TEST_UUID,
      status_list: JSON.stringify(createTestBitstringCredential()),
      format: "bitstring",
    });
    const res = await update({
      vc: createTestBitstringCredential(
        {},
        { encodedList: encodedListOfBytes(32768) },
      ),
    });
    expect(res.status).toBe(400);
  });

  it("rejects a PATCH that changes statusMessages", async () => {
    const messages = (second: string) => ({
      statusPurpose: "message",
      statusSize: 2,
      encodedList: encodedListOfBytes(32768),
      statusMessages: [
        { status: "0x0", message: "valid" },
        { status: "0x1", message: second },
      ],
    });
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, messages("suspended")),
    });

    const same = await update({
      vc: createTestBitstringCredential({}, messages("suspended")),
    });
    expect(same.status).toBe(200);

    const res = await update({
      vc: createTestBitstringCredential({}, messages("revoked")),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "statusMessages cannot be changed after creation",
    });
  });

  it("rejects a token PATCH with a different number of entries", async () => {
    await create({ id: TEST_UUID, jwt: tokenListOfBytes(1024) });
    expect((await update({ jwt: tokenListOfBytes(1024) })).status).toBe(200);

    const res = await update({ jwt: tokenListOfBytes(512) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "number of entries in lst cannot be changed after creation",
    });
  });
});

describe("If-Match parsing", () => {
  beforeEach(async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
  });

  const withIfMatch = (value: string) =>
    update(
      { vc: createTestBitstringCredential() },
      { ...AUTH, "if-match": value },
    );

  it("treats a comma inside a tag as part of the tag", async () => {
    expect((await withIfMatch('"a,b"')).status).toBe(412);
    expect((await withIfMatch('"a,b", "0"')).status).toBe(200);
  });

  it("allows empty list elements", async () => {
    expect((await withIfMatch(' , "1",, ')).status).toBe(412);
  });

  it("rejects tags that are not separated by commas", async () => {
    expect((await withIfMatch('"0" "1"')).status).toBe(400);
  });
});

describe("GET conditional requests", () => {
  const get = (headers: Record<string, string> = {}) =>
    app.request(`/status-lists/${TEST_UUID}`, { headers });

  it("answers 304 when If-None-Match matches the current version", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    const res = await get({ "if-none-match": '"0"' });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await res.text()).toBe("");
  });

  it("uses weak comparison for If-None-Match", async () => {
    await create({ id: TEST_UUID, jwt: createTestStatusListJwt() });
    expect((await get({ "if-none-match": 'W/"0"' })).status).toBe(304);
  });

  it("sends the list when the cached version is stale", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    await update({ vc: createTestBitstringCredential() });
    const res = await get({ "if-none-match": '"0"' });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"1"');
  });

  it("ignores a malformed If-None-Match", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    expect((await get({ "if-none-match": "nope" })).status).toBe(200);
  });
});

describe("token list caching", () => {
  const cacheControl = async () =>
    (await app.request(`/status-lists/${TEST_UUID}`)).headers.get(
      "cache-control",
    );
  const now = () => Math.floor(Date.now() / 1000);

  it("uses ttl (seconds) as max-age", async () => {
    await create({ id: TEST_UUID, jwt: tokenListOfBytes(16, { ttl: 600 }) });
    expect(await cacheControl()).toBe("public, max-age=600");
  });

  it("never caches past exp", async () => {
    await create({
      id: TEST_UUID,
      jwt: tokenListOfBytes(16, { ttl: 3600, exp: now() + 100 }),
    });
    const maxAge = Number((await cacheControl())?.split("max-age=")[1]);
    expect(maxAge).toBeGreaterThan(90);
    expect(maxAge).toBeLessThanOrEqual(100);
  });

  it("uses no-store for an expired token", async () => {
    await create({
      id: TEST_UUID,
      jwt: tokenListOfBytes(16, { ttl: 3600, exp: now() - 1 }),
    });
    expect(await cacheControl()).toBe("no-store");
  });

  it("uses no-store without ttl or exp", async () => {
    await create({ id: TEST_UUID, jwt: tokenListOfBytes(16) });
    expect(await cacheControl()).toBe("no-store");
  });
});
