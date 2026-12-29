/**
 * Contract tests that pin the exact HTTP behaviour of the server, including
 * the validation error bodies produced by zod and the responses produced by
 * Hono itself. They exist so dependency upgrades (zod, hono,
 * @sd-jwt/jwt-status-list, drizzle, the database) cannot silently change the API.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { getListFromStatusListJWT, StatusList } from "@sd-jwt/jwt-status-list";
import { app } from "../src/index";
import { clearDb, createTestStatusListJwt } from "./helpers";

const ID = "00000000-0000-4000-8000-0000000000a1";
const API_KEY = "test-api-key";

type Bits = 1 | 2 | 4 | 8;

function statusListJwt(statuses: number[], bits: Bits): string {
  const lst = new StatusList(statuses, bits).compressStatusList();
  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "ES256", typ: "statuslist+jwt" })}.${encode({
    status_list: { bits, lst },
    iss: "test",
    sub: "test",
    iat: 0,
  })}.fakesig`;
}

function send(
  method: "POST" | "PATCH",
  path: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      ...headers,
    },
    body,
  });
}

const post = (body: unknown, headers?: Record<string, string>) =>
  send("POST", "/status-lists", JSON.stringify(body), headers);

const patch = (id: string, body: unknown, headers?: Record<string, string>) =>
  send("PATCH", `/status-lists/${id}`, JSON.stringify(body), headers);

beforeEach(async () => {
  await clearDb();
});

// The create and update schemas are unions of strict objects (token { jwt }
// or bitstring { vc }), so most validation failures report one
// invalid_union issue with the errors of each branch.
const undefinedField = (field: string, expected = "string") => ({
  expected,
  code: "invalid_type",
  path: [field],
  message: `Invalid input: expected ${expected}, received undefined`,
});

const union = (...branches: unknown[][]) => ({
  code: "invalid_union",
  errors: branches,
  path: [],
  message: "Invalid input",
});

const jwtKeyNotAllowed = {
  code: "unrecognized_keys",
  keys: ["jwt"],
  path: [],
  message: 'Unrecognized key: "jwt"',
};

describe("zod validation error shapes", () => {
  it("POST with missing id", async () => {
    const res = await post({ jwt: "x" });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({
      error: [
        union(
          [undefinedField("id")],
          [
            undefinedField("id"),
            undefinedField("vc", "object"),
            jwtKeyNotAllowed,
          ],
        ),
      ],
    });
  });

  it("POST with a non-UUID id", async () => {
    const res = await post({ id: "nope", jwt: "x" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: Record<string, unknown>[] };
    expect(body.error).toHaveLength(1);
    expect(body.error[0]).toMatchObject({
      origin: "string",
      code: "invalid_format",
      format: "uuid",
      path: ["id"],
      message: "Invalid UUID",
    });
    expect(body.error[0]?.pattern).toEqual(expect.any(String));
  });

  it("POST with an empty jwt", async () => {
    const res = await post({ id: ID, jwt: "" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: [
        {
          origin: "string",
          code: "too_small",
          minimum: 1,
          inclusive: true,
          path: ["jwt"],
          message: "Too small: expected string to have >=1 characters",
        },
      ],
    });
  });

  it("POST with wrong types reports every issue in order", async () => {
    const res = await post({ id: 5, jwt: null });
    expect(res.status).toBe(400);
    const idNumber = {
      expected: "string",
      code: "invalid_type",
      path: ["id"],
      message: "Invalid input: expected string, received number",
    };
    expect(await res.json()).toEqual({
      error: [
        union(
          [
            idNumber,
            {
              expected: "string",
              code: "invalid_type",
              path: ["jwt"],
              message: "Invalid input: expected string, received null",
            },
          ],
          [idNumber, undefinedField("vc", "object"), jwtKeyNotAllowed],
        ),
      ],
    });
  });

  it("POST with a JSON array body", async () => {
    const res = await post([]);
    expect(res.status).toBe(400);
    const notObject = {
      expected: "object",
      code: "invalid_type",
      path: [],
      message: "Invalid input: expected object, received array",
    };
    expect(await res.json()).toEqual({
      error: [union([notObject], [notObject])],
    });
  });

  it("POST without a JSON content type validates an empty object", async () => {
    const res = await app.request("/status-lists", {
      method: "POST",
      headers: { "x-api-key": API_KEY },
      body: JSON.stringify({ id: ID, jwt: createTestStatusListJwt() }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: [
        union(
          [undefinedField("id"), undefinedField("jwt")],
          [undefinedField("id"), undefinedField("vc", "object")],
        ),
      ],
    });
  });

  it("PATCH with missing jwt", async () => {
    const res = await patch(ID, {});
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: [union([undefinedField("jwt")], [undefinedField("vc", "object")])],
    });
  });

  it("unknown body fields are rejected with an invalid_union of every branch", async () => {
    // zod >= 4.5 would report only the closest branch here; the route keeps
    // the zod 4.4 shape. Compared as text so key order stays byte-identical.
    const jwt = createTestStatusListJwt();
    const res = await post({ id: ID, jwt, extra: true });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe(
      JSON.stringify({
        error: [
          {
            code: "invalid_union",
            errors: [
              [
                {
                  code: "unrecognized_keys",
                  keys: ["extra"],
                  path: [],
                  message: 'Unrecognized key: "extra"',
                },
              ],
              [
                {
                  expected: "object",
                  code: "invalid_type",
                  path: ["vc"],
                  message: "Invalid input: expected object, received undefined",
                },
                {
                  code: "unrecognized_keys",
                  keys: ["jwt", "extra"],
                  path: [],
                  message: 'Unrecognized keys: "jwt", "extra"',
                },
              ],
            ],
            path: [],
            message: "Invalid input",
          },
        ],
      }),
    );
  });

  it("unknown update fields are rejected with an invalid_union of every branch", async () => {
    const jwt = createTestStatusListJwt();
    const res = await patch(ID, { jwt, extra: true }, { "if-match": '"0"' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { code: string; errors: unknown[] }[];
    };
    expect(body.error).toHaveLength(1);
    expect(body.error[0]?.code).toBe("invalid_union");
    expect(body.error[0]?.errors).toHaveLength(2);
  });
});

describe("Hono framework responses", () => {
  it("malformed JSON returns 400 text body", async () => {
    const res = await send("POST", "/status-lists", "{bad");
    expect(res.status).toBe(400);
    // On Bun (the production runtime) this response has no Content-Type.
    // Node adds text/plain, which is what the old vitest run observed.
    expect(res.headers.get("content-type")).toBeNull();
    expect(await res.text()).toBe("Malformed JSON in request body");
  });

  it("unknown route returns 404", async () => {
    const res = await app.request("/does-not-exist");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("404 Not Found");
  });

  it("unsupported method returns 404", async () => {
    const res = await app.request(`/status-lists/${ID}`, { method: "PUT" });
    expect(res.status).toBe(404);
  });

  it("GET / serves HTML", async () => {
    const res = await app.request("/");
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await res.text()).toBe("Status List Server");
  });

  it("GET /health serves JSON", async () => {
    const res = await app.request("/health");
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
  });
});

describe("auth", () => {
  it("checks the API key before validating the body", async () => {
    const res = await post({}, { "x-api-key": "" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("PATCH checks the API key before validating the list id", async () => {
    const res = await patch("not-a-uuid", { jwt: "x" }, { "x-api-key": "no" });
    expect(res.status).toBe(401);
  });

  it("accepts the API key header in any case", async () => {
    const res = await app.request("/status-lists", {
      method: "POST",
      headers: { "content-type": "application/json", "X-API-KEY": API_KEY },
      body: JSON.stringify({ id: ID, jwt: createTestStatusListJwt() }),
    });
    expect(res.status).toBe(201);
  });

  it("GET does not need an API key", async () => {
    await post({ id: ID, jwt: createTestStatusListJwt() });
    const res = await app.request(`/status-lists/${ID}`);
    expect(res.status).toBe(200);
  });
});

describe("token status list JWT round trip", () => {
  it.each([1, 2, 4, 8] as const)(
    "stores and serves a %i-bit list unchanged",
    async (bits) => {
      const max = 2 ** bits - 1;
      const statuses = Array.from({ length: 64 }, (_, i) => i % (max + 1));
      const jwt = statusListJwt(statuses, bits);

      const created = await post({ id: ID, jwt });
      expect(created.status).toBe(201);

      const res = await app.request(`/status-lists/${ID}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        "application/statuslist+jwt",
      );
      const served = await res.text();
      expect(served).toBe(jwt);

      const list = getListFromStatusListJWT(served);
      expect(list.getBitsPerStatus()).toBe(bits);
      expect(statuses.map((_, i) => list.getStatus(i))).toEqual(statuses);
    },
  );

  it("PATCH replaces the stored list and GET serves the new one", async () => {
    const before = statusListJwt(new Array(16).fill(0), 2);
    const after = statusListJwt([3, 2, 1, 0, ...new Array(12).fill(1)], 2);
    const created = await post({ id: ID, jwt: before });
    expect(created.status).toBe(201);
    const etag = created.headers.get("etag");
    expect(etag).toBe('"0"');

    const res = await patch(ID, { jwt: after }, { "if-match": etag ?? "" });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"1"');
    expect(await res.json()).toEqual({ id: ID });

    const served = await (await app.request(`/status-lists/${ID}`)).text();
    expect(served).toBe(after);
    const list = getListFromStatusListJWT(served);
    expect([0, 1, 2, 3].map((i) => list.getStatus(i))).toEqual([3, 2, 1, 0]);
  });

  it("rejects a JWT whose payload has no status_list", async () => {
    const encode = (obj: object) =>
      Buffer.from(JSON.stringify(obj)).toString("base64url");
    const jwt = `${encode({ alg: "ES256" })}.${encode({ iss: "x" })}.sig`;
    const res = await post({ id: ID, jwt });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid status list JWT" });
  });

  it("PATCH with an invalid JWT leaves the stored list untouched", async () => {
    const jwt = createTestStatusListJwt();
    await post({ id: ID, jwt });
    const res = await patch(ID, { jwt: "a.b.c" }, { "if-match": '"0"' });
    expect(res.status).toBe(400);
    expect(await (await app.request(`/status-lists/${ID}`)).text()).toBe(jwt);
  });

  it("PATCH that changes bits leaves the stored list untouched", async () => {
    const jwt = createTestStatusListJwt(1);
    await post({ id: ID, jwt });
    const res = await patch(
      ID,
      { jwt: createTestStatusListJwt(4) },
      { "if-match": '"0"' },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "bits cannot be changed after creation",
    });
    expect(await (await app.request(`/status-lists/${ID}`)).text()).toBe(jwt);
  });

  it("creating an existing id returns 409 and keeps the first list", async () => {
    const first = createTestStatusListJwt(1);
    expect((await post({ id: ID, jwt: first })).status).toBe(201);
    const res = await post({ id: ID, jwt: createTestStatusListJwt(2) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Status list already exists" });
    expect(await (await app.request(`/status-lists/${ID}`)).text()).toBe(first);
  });

  it("PATCH without If-Match returns 428", async () => {
    await post({ id: ID, jwt: createTestStatusListJwt() });
    const res = await patch(ID, { jwt: createTestStatusListJwt() });
    expect(res.status).toBe(428);
    expect(await res.json()).toEqual({
      error: "If-Match with the ETag of the status list you read is required",
    });
  });

  it("PATCH with a stale ETag returns 412", async () => {
    await post({ id: ID, jwt: createTestStatusListJwt() });
    const ok = await patch(
      ID,
      { jwt: createTestStatusListJwt() },
      { "if-match": '"0"' },
    );
    expect(ok.status).toBe(200);
    const stale = await patch(
      ID,
      { jwt: createTestStatusListJwt() },
      { "if-match": '"0"' },
    );
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({
      error: "Status list has been modified",
    });
  });

  it("GET serves the ETag and Cache-Control of a token list", async () => {
    await post({ id: ID, jwt: createTestStatusListJwt() });
    const res = await app.request(`/status-lists/${ID}`);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
