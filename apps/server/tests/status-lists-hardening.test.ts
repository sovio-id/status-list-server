import { deflateSync } from "node:zlib";
import { insertStatusList } from "@status-list-server/db";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import {
  clearDb,
  createTestBitstringCredential,
  createTestStatusListJwt,
  encodedListOfBytes,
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

const update = (body: unknown, headers: Record<string, string> = AUTH) =>
  app.request(`/status-lists/${TEST_UUID}`, request("PATCH", body, headers));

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
    const res = await create(oversizedBody);
    expect(res.status).toBe(400);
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

  it("requires statusSize and statusMessages for the message purpose", async () => {
    const missing = createTestBitstringCredential(
      {},
      { statusPurpose: "message" },
    );
    const res = await create({ id: TEST_UUID, vc: missing });
    expect(res.status).toBe(400);
    const messages = await issueMessages(res);
    expect(messages).toContain("statusSize is required");
    expect(messages).toContain("statusMessages is required");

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
    await insertStatusList({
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

  it("accepts *", async () => {
    const res = await update({ vc: vc() }, { ...AUTH, "if-match": "*" });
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

  it("updates unconditionally when If-Match is absent", async () => {
    expect((await update({ vc: vc() })).status).toBe(200);
    const res = await update({ vc: vc() });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"2"');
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

describe("stored metadata cache", () => {
  const cacheControl = async () =>
    (await app.request(`/status-lists/${TEST_UUID}`)).headers.get(
      "cache-control",
    );

  it("picks up a new ttl after an update", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    expect(await cacheControl()).toBe("public, max-age=300");

    await update({ vc: createTestBitstringCredential({}, { ttl: 60000 }) });
    expect(await cacheControl()).toBe("public, max-age=60");
  });

  it("does not serve stale metadata for a row recreated out of band", async () => {
    await create({
      id: TEST_UUID,
      vc: createTestBitstringCredential({}, { ttl: 300000 }),
    });
    expect(await cacheControl()).toBe("public, max-age=300");

    // Same id, back at version 0, written directly to the database.
    await clearDb({ keepCache: true });
    await insertStatusList({
      id: TEST_UUID,
      status_list: JSON.stringify(createTestBitstringCredential()),
      format: "bitstring",
    });
    expect(await cacheControl()).toBe("no-store");
  });

  it("still enforces immutable fields when metadata comes from the cache", async () => {
    await create({ id: TEST_UUID, vc: createTestBitstringCredential() });
    await app.request(`/status-lists/${TEST_UUID}`);
    const res = await update({
      vc: createTestBitstringCredential({}, { statusPurpose: "suspension" }),
    });
    expect(res.status).toBe(400);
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
    await clearDb({ keepCache: false });
    await insertStatusList({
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
