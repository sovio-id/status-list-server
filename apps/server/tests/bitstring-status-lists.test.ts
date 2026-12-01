import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import {
  clearDb,
  createTestBitstringCredential,
  createTestStatusListJwt,
} from "./helpers";

const TEST_UUID = "00000000-0000-4000-8000-000000000101";
const TEST_UUID_2 = "00000000-0000-4000-8000-000000000102";
const API_KEY = "test-api-key";
const MIN_STATUS_ENTRIES = 131072;

const encodeListOfSize = (entries: number, statusSize = 1): string =>
  `u${gzipSync(Buffer.alloc((entries * statusSize) / 8)).toString("base64url")}`;

const json = (
  body: unknown,
  headers?: Record<string, string>,
  method = "POST",
) =>
  new Request("http://localhost", {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const patch = (body: unknown, headers?: Record<string, string>) =>
  json(body, headers, "PATCH");

beforeEach(async () => {
  await clearDb();
});

describe("POST /status-lists (bitstring)", () => {
  it("returns 401 when no API key is provided", async () => {
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc: createTestBitstringCredential() }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("returns 400 when both jwt and vc are provided", async () => {
    const res = await app.request(
      "/status-lists",
      json(
        {
          id: TEST_UUID,
          jwt: createTestStatusListJwt(),
          vc: createTestBitstringCredential(),
        },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when neither jwt nor vc is provided", async () => {
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when vc is not a BitstringStatusListCredential", async () => {
    const res = await app.request(
      "/status-lists",
      json(
        {
          id: TEST_UUID,
          vc: createTestBitstringCredential({
            type: ["VerifiableCredential"],
          }),
        },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when vc is missing the VCDM 2.0 context", async () => {
    const res = await app.request(
      "/status-lists",
      json(
        {
          id: TEST_UUID,
          vc: createTestBitstringCredential({
            "@context": ["https://example.com"],
          }),
        },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when credentialSubject is missing encodedList", async () => {
    const vc = createTestBitstringCredential();
    // @ts-expect-error intentionally removing a required field
    delete vc.credentialSubject.encodedList;
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when encodedList is not valid gzip data", async () => {
    const vc = createTestBitstringCredential({}, { encodedList: "uH4sIA" });
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when encodedList is shorter than 131072 bits", async () => {
    const shortList = `u${gzipSync(Buffer.alloc(8)).toString("base64url")}`;
    const vc = createTestBitstringCredential({}, { encodedList: shortList });
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when encodedList exceeds the encoded input limit", async () => {
    const encodedList = `u${"A".repeat(2 * 1024 * 1024 + 1)}`;
    const vc = createTestBitstringCredential({}, { encodedList });
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when encodedList expands beyond the decompression limit", async () => {
    const encodedList = `u${gzipSync(Buffer.alloc(2 * 1024 * 1024, 1)).toString("base64url")}`;
    const vc = createTestBitstringCredential({}, { encodedList });
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when statusSize=2 leaves fewer than 131072 entries", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        encodedList: encodeListOfSize(MIN_STATUS_ENTRIES / 2, 2),
        statusSize: 2,
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("accepts statusSize=2 with at least 131072 entries", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
        statusSize: 2,
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(201);
  });

  it("accepts statusPurpose as an array", async () => {
    const vc = createTestBitstringCredential(
      {},
      { statusPurpose: ["revocation", "suspension"] },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(201);
  });

  it("returns 400 when message purpose omits statusSize", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        statusPurpose: "message",
        statusMessages: [
          { status: "0x0", message: "unset" },
          { status: "0x1", message: "set" },
        ],
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when message purpose omits statusMessages", async () => {
    const vc = createTestBitstringCredential(
      {},
      { statusPurpose: "message", statusSize: 1 },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when statusMessages length does not match statusSize", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
        statusPurpose: "message",
        statusSize: 2,
        statusMessages: [
          { status: "0x0", message: "unset" },
          { status: "0x1", message: "set" },
        ],
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 400 when statusMessages repeat status values", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        statusPurpose: "message",
        statusSize: 1,
        statusMessages: [
          { status: "0x0", message: "unset" },
          { status: "0x0", message: "set" },
        ],
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("accepts message purpose with complete statusMessages", async () => {
    const vc = createTestBitstringCredential(
      {},
      {
        encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
        statusPurpose: "message",
        statusSize: 2,
        statusMessages: [
          { status: "0x0", message: "pending" },
          { status: "0x1", message: "accepted" },
          { status: "0x2", message: "rejected" },
          { status: "0x3", message: "undefined" },
        ],
      },
    );
    const res = await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(201);
  });

  it("creates a bitstring status list and returns 201 with id", async () => {
    const res = await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(res.headers.get("location")).toBe(`/status-lists/${TEST_UUID}`);
    expect(await res.json()).toEqual({ id: TEST_UUID });
  });

  it("still creates a token status list and returns 201 with id", async () => {
    const res = await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, jwt: createTestStatusListJwt() },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: TEST_UUID });
  });
});

describe("PATCH /status-lists/:list_id (bitstring)", () => {
  it("returns 401 when no API key is provided", async () => {
    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("updates a bitstring status list and returns 200 with id", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: TEST_UUID });
  });

  it("returns 400 when statusSize changes", async () => {
    await app.request(
      "/status-lists",
      json(
        {
          id: TEST_UUID,
          vc: createTestBitstringCredential({}, { statusSize: 1 }),
        },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        {
          vc: createTestBitstringCredential(
            {},
            {
              encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
              statusSize: 2,
            },
          ),
        },
        { "x-api-key": API_KEY },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "statusSize cannot be changed after creation",
    });
  });

  it("updates a bitstring list with multiple credentialSubjects", async () => {
    const subject = createTestBitstringCredential().credentialSubject;
    const vc = {
      "@context": ["https://www.w3.org/ns/credentials/v2"],
      id: "https://example.com/status-lists/multi",
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: "did:key:z6MktestIssuer",
      validFrom: new Date(0).toISOString(),
      credentialSubject: [
        { ...subject, statusSize: 1 },
        {
          ...subject,
          encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
          statusSize: 2,
        },
      ],
    };

    await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(200);
  });

  it("returns 400 when any credentialSubject statusSize changes", async () => {
    const subject = createTestBitstringCredential().credentialSubject;
    const vc = {
      "@context": ["https://www.w3.org/ns/credentials/v2"],
      id: "https://example.com/status-lists/multi",
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: "did:key:z6MktestIssuer",
      validFrom: new Date(0).toISOString(),
      credentialSubject: [
        { ...subject, statusSize: 1 },
        {
          ...subject,
          encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 2),
          statusSize: 2,
        },
      ],
    };

    await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );

    const updatedVc = {
      ...vc,
      credentialSubject: [
        vc.credentialSubject[0],
        {
          ...vc.credentialSubject[1],
          encodedList: encodeListOfSize(MIN_STATUS_ENTRIES, 3),
          statusSize: 3,
        },
      ],
    };

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: updatedVc }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "statusSize cannot be changed after creation",
    });
  });

  it("returns 400 when a token payload targets a bitstring list", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ jwt: createTestStatusListJwt() }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Payload format does not match stored format",
    });
  });

  it("returns 400 when a bitstring payload targets a token list", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, jwt: createTestStatusListJwt() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Payload format does not match stored format",
    });
  });

  it("returns 404 when status list does not exist", async () => {
    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }, { "x-api-key": API_KEY }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });
});

describe("GET /status-lists/:list_id (bitstring)", () => {
  it("returns the bitstring credential with application/ld+json content type", async () => {
    const vc = createTestBitstringCredential();
    await app.request(
      "/status-lists",
      json({ id: TEST_UUID_2, vc }, { "x-api-key": API_KEY }),
    );

    const res = await app.request(`/status-lists/${TEST_UUID_2}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/ld+json");
    expect(await res.json()).toEqual(vc);
  });

  it("uses ttl for Cache-Control", async () => {
    const vc = createTestBitstringCredential({}, { ttl: 60000 });
    await app.request(
      "/status-lists",
      json({ id: TEST_UUID, vc }, { "x-api-key": API_KEY }),
    );

    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
  });

  it("keeps no-store when ttl is absent", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(`/status-lists/${TEST_UUID}`);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("PATCH /status-lists/:list_id optimistic concurrency", () => {
  it("returns and increments the ETag version", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const getBefore = await app.request(`/status-lists/${TEST_UUID}`);
    expect(getBefore.headers.get("etag")).toBe('"0"');

    const patchRes = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": '"0"' },
      ),
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get("etag")).toBe('"1"');

    const getAfter = await app.request(`/status-lists/${TEST_UUID}`);
    expect(getAfter.headers.get("etag")).toBe('"1"');
  });

  it("rejects a stale If-Match with 412", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": '"5"' },
      ),
    );
    expect(res.status).toBe(412);
    expect(await res.json()).toEqual({
      error: "Status list has been modified",
    });
  });

  it("rejects a malformed If-Match with 400", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": "nope" },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid If-Match header" });
  });

  it("rejects a weak If-Match with 400", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const res = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": 'W/"0"' },
      ),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid If-Match header" });
  });

  it("accepts If-Match * without version comparison", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const first = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": "*" },
      ),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("etag")).toBe('"1"');

    const second = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch(
        { vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY, "if-match": "*" },
      ),
    );
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).toBe('"2"');
  });

  it("allows PATCH without If-Match to update unconditionally", async () => {
    await app.request(
      "/status-lists",
      json(
        { id: TEST_UUID, vc: createTestBitstringCredential() },
        { "x-api-key": API_KEY },
      ),
    );

    const first = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }, { "x-api-key": API_KEY }),
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("etag")).toBe('"1"');

    const second = await app.request(
      `/status-lists/${TEST_UUID}`,
      patch({ vc: createTestBitstringCredential() }, { "x-api-key": API_KEY }),
    );
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).toBe('"2"');
  });
});
