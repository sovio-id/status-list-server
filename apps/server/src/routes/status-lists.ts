import {
  getStatusListById,
  insertStatusList,
  type StatusListFormat,
  updateStatusList,
} from "@status-list-server/db";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { validator } from "hono/validator";
import { z } from "zod";
import {
  bitstringStatusListCredentialSchema,
  cacheControlForTtl,
  immutableSubjectChange,
  readSubjectMeta,
} from "../lib/bitstring-status-list";
import { etag, parseIfMatch } from "../lib/if-match";
import { MAX_REQUEST_BODY_BYTES } from "../lib/limits";
import { listMetaFor } from "../lib/list-meta-cache";
import { validateTokenStatusListJwt } from "../lib/token-status-list";
import { apiKeyAuth } from "../middleware/api-key";

const app = new Hono();

const uuidSchema = z.uuid();

const TOKEN_CONTENT_TYPE = "application/statuslist+jwt";
const BITSTRING_CONTENT_TYPE = "application/ld+json";

// Strict objects keep { jwt } and { vc } apart: a body carrying both, or
// any unknown top-level field, is rejected with 400.
const tokenCreateSchema = z.strictObject({
  id: uuidSchema,
  jwt: z.string().min(1),
});

const bitstringCreateSchema = z.strictObject({
  id: uuidSchema,
  vc: bitstringStatusListCredentialSchema,
});

const createStatusListSchema = z.union([
  tokenCreateSchema,
  bitstringCreateSchema,
]);

const tokenUpdateSchema = z.strictObject({
  jwt: z.string().min(1),
});

const bitstringUpdateSchema = z.strictObject({
  vc: bitstringStatusListCredentialSchema,
});

const updateStatusListSchema = z.union([
  tokenUpdateSchema,
  bitstringUpdateSchema,
]);

const limitBody = bodyLimit({
  maxSize: MAX_REQUEST_BODY_BYTES,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

const isUniqueViolation = (error: unknown): boolean => {
  let current: unknown = error;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (
      (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) ||
      current.message.includes("UNIQUE constraint failed")
    ) {
      return true;
    }
    current = current.cause;
  }
  return false;
};

const storedListInvalid = (c: Context) =>
  c.json({ error: "Stored status list is invalid" }, 500);

// POST /status-lists
app.post(
  "/",
  apiKeyAuth,
  limitBody,
  validator("json", (value, c) => {
    const result = createStatusListSchema.safeParse(value);
    if (!result.success) {
      return c.json({ error: result.error.issues }, 400);
    }
    return result.data;
  }),
  async (c) => {
    const data = c.req.valid("json");

    if ("jwt" in data && validateTokenStatusListJwt(data.jwt) === undefined) {
      return c.json({ error: "Invalid status list JWT" }, 400);
    }

    try {
      await insertStatusList(
        "jwt" in data
          ? { id: data.id, status_list: data.jwt, format: "token" }
          : {
              id: data.id,
              status_list: JSON.stringify(data.vc),
              format: "bitstring",
            },
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        return c.json({ error: "Status list already exists" }, 409);
      }
      throw error;
    }

    return c.json({ id: data.id }, 201, {
      ETag: etag(0),
      Location: `${c.req.path.replace(/\/$/, "")}/${data.id}`,
    });
  },
);

// PATCH /status-lists/:list_id
app.patch(
  "/:list_id",
  apiKeyAuth,
  limitBody,
  validator("json", (value, c) => {
    const result = updateStatusListSchema.safeParse(value);
    if (!result.success) {
      return c.json({ error: result.error.issues }, 400);
    }
    return result.data;
  }),
  async (c) => {
    const listId = c.req.param("list_id");

    if (!uuidSchema.safeParse(listId).success) {
      return c.json({ error: "Invalid list ID" }, 400);
    }

    const ifMatch = parseIfMatch(c.req.header("if-match"));
    if (ifMatch.kind === "invalid") {
      return c.json({ error: "Invalid If-Match header" }, 400);
    }

    const data = c.req.valid("json");

    const row = await getStatusListById(listId);

    if (!row) {
      return c.json({ error: "Not found" }, 404);
    }

    // Only a client that sent a matching strong ETag gets a conditional
    // write. Without If-Match (or with "*") the update is unconditional:
    // the fields checked below cannot change after creation, so a
    // concurrent writer cannot invalidate them.
    let expectedVersion: number | undefined;
    if (ifMatch.kind === "tags") {
      if (!ifMatch.versions.includes(row.version)) {
        return c.json({ error: "Status list has been modified" }, 412);
      }
      expectedVersion = row.version;
    }

    const payloadFormat: StatusListFormat =
      "jwt" in data ? "token" : "bitstring";

    if (row.format !== payloadFormat) {
      return c.json(
        { error: "Payload format does not match stored format" },
        400,
      );
    }

    const stored = listMetaFor(row);
    if (!stored || stored.format !== row.format) {
      return storedListInvalid(c);
    }

    let statusList: string;

    if ("jwt" in data) {
      const newBits = validateTokenStatusListJwt(data.jwt);
      if (newBits === undefined) {
        return c.json({ error: "Invalid status list JWT" }, 400);
      }

      if (stored.format !== "token" || stored.bits !== newBits) {
        return c.json({ error: "bits cannot be changed after creation" }, 400);
      }

      statusList = data.jwt;
    } else {
      const incoming = readSubjectMeta(data.vc);
      if (!incoming) {
        return c.json({ error: "Invalid credentialSubject" }, 400);
      }

      const change =
        stored.format === "bitstring"
          ? immutableSubjectChange(stored.subjects, incoming)
          : "Payload format does not match stored format";
      if (change) {
        return c.json({ error: change }, 400);
      }

      statusList = JSON.stringify(data.vc);
    }

    const updated = await updateStatusList(listId, statusList, expectedVersion);
    if (!updated) {
      // Conditional write lost a race, or the row was deleted meanwhile.
      return expectedVersion === undefined
        ? c.json({ error: "Not found" }, 404)
        : c.json({ error: "Status list has been modified" }, 412);
    }

    return c.json({ id: listId }, 200, { ETag: etag(updated.version) });
  },
);

// GET /status-lists/:list_id
app.get("/:list_id", async (c) => {
  const listId = c.req.param("list_id");

  if (!uuidSchema.safeParse(listId).success) {
    return c.json({ error: "Invalid list ID" }, 400);
  }

  const row = await getStatusListById(listId);

  if (!row) {
    return c.json({ error: "Not found" }, 404);
  }

  if (row.format === "bitstring") {
    const meta = listMetaFor(row);
    return c.body(row.status_list, 200, {
      "Content-Type": BITSTRING_CONTENT_TYPE,
      "Cache-Control": cacheControlForTtl(
        meta?.format === "bitstring" ? meta.ttlMs : null,
      ),
      ETag: etag(row.version),
    });
  }

  return c.text(row.status_list, 200, {
    "Content-Type": TOKEN_CONTENT_TYPE,
    "Cache-Control": "no-store",
    ETag: etag(row.version),
  });
});

export { app as statusListsRoute };
