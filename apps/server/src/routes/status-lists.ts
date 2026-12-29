import {
  getStatusListById,
  insertStatusList,
  type StatusListFormat,
  updateStatusList,
} from "@status-list-server/db";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { validator } from "hono/validator";
import { z } from "zod";
import {
  bitstringStatusListCredentialSchema,
  cacheControlForTtl,
  immutableSubjectChange,
} from "../lib/bitstring-status-list";
import { etag, ifNoneMatchMatches, parseIfMatch } from "../lib/if-match";
import {
  MAX_DECOMPRESSED_LIST_BYTES,
  MAX_REQUEST_BODY_BYTES,
} from "../lib/limits";
import {
  bitstringListMeta,
  type ListMeta,
  listMetaFor,
  serializeListMeta,
} from "../lib/list-meta";
import {
  readTokenStatusList,
  tokenCacheControl,
} from "../lib/token-status-list";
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

// zod >= 4.5 no longer stops at unrecognized keys, so a union of strict
// objects now reports only the closest branch's issues. Keep the zod <= 4.4
// response clients already see: one invalid_union listing every branch.
const compatUnionIssues = (
  options: readonly z.ZodType[],
  value: unknown,
  issues: z.core.$ZodIssue[],
): unknown[] => {
  if (
    !issues.some((i) => i.code === "unrecognized_keys" && i.path.length === 0)
  ) {
    return issues;
  }
  return [
    {
      code: "invalid_union",
      errors: options.map((o) => o.safeParse(value).error?.issues ?? []),
      path: [],
      message: "Invalid input",
    },
  ];
};

const rejectTooLarge = bodyLimit({
  maxSize: MAX_REQUEST_BODY_BYTES,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

// Hono 4 cut an over-limit body sent without Content-Length mid-read, so the
// JSON validator answered 400 "Malformed JSON in request body". Hono 5
// buffers it in the middleware instead and would answer 413. Keep the hono 4
// response for streamed bodies.
const rejectTooLargeStream = bodyLimit({
  maxSize: MAX_REQUEST_BODY_BYTES,
  onError: () => {
    throw new HTTPException(400, { message: "Malformed JSON in request body" });
  },
});

// Same test as hono's json validator: it only reads JSON bodies.
const JSON_MEDIA_TYPE = /^application\/([\w.-]+\+)?json$/i;

const limitBody = createMiddleware((c, next) => {
  const headers = c.req.raw.headers;
  if (headers.has("content-length") && !headers.has("transfer-encoding")) {
    return rejectTooLarge(c, next);
  }
  // Hono 4 never read a streamed body the validator skipped, so never failed it.
  const mediaType =
    (headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  if (!JSON_MEDIA_TYPE.test(mediaType)) {
    return next();
  }
  return rejectTooLargeStream(c, next);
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
      const issues = compatUnionIssues(
        createStatusListSchema.options,
        value,
        result.error.issues,
      );
      return c.json({ error: issues }, 400);
    }
    return result.data;
  }),
  async (c) => {
    const data = c.req.valid("json");

    let meta: ListMeta;
    let statusList: string;
    if ("jwt" in data) {
      const token = readTokenStatusList(data.jwt);
      if (token === undefined) {
        return c.json({ error: "Invalid status list JWT" }, 400);
      }
      meta = { format: "token", ...token };
      statusList = data.jwt;
    } else {
      meta = bitstringListMeta(data.vc.subjects);
      statusList = JSON.stringify(data.vc.credential);
    }

    let inserted: Awaited<ReturnType<typeof insertStatusList>>;
    try {
      inserted = await insertStatusList({
        id: data.id,
        status_list: statusList,
        format: meta.format,
        meta: serializeListMeta(meta),
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return c.json({ error: "Status list already exists" }, 409);
      }
      throw error;
    }

    return c.json({ id: data.id }, 201, {
      ETag: etag(inserted?.version ?? 0),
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
      const issues = compatUnionIssues(
        updateStatusListSchema.options,
        value,
        result.error.issues,
      );
      return c.json({ error: issues }, 400);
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

    // Clients update a list by reading it, changing some bits and writing the
    // whole list back. Without the ETag of the version they read, two such
    // writes would silently overwrite each other and lose a revocation, so
    // the write must be conditional on that ETag (RFC 6585 section 3). "*"
    // only says the list exists, which does not prevent a lost update. A
    // missing list is still 404: there is no ETag to send for it.
    if (ifMatch.kind !== "tags") {
      return c.json(
        {
          error:
            "If-Match with the ETag of the status list you read is required",
        },
        428,
      );
    }
    if (!ifMatch.versions.includes(row.version)) {
      return c.json({ error: "Status list has been modified" }, 412);
    }
    const expectedVersion = row.version;

    const payloadFormat: StatusListFormat =
      "jwt" in data ? "token" : "bitstring";

    if (row.format !== payloadFormat) {
      return c.json(
        { error: "Payload format does not match stored format" },
        400,
      );
    }

    const stored = await listMetaFor(row);
    if (!stored || stored.format !== row.format) {
      return storedListInvalid(c);
    }

    let statusList: string;
    let meta: ListMeta;

    if ("jwt" in data) {
      if (stored.format !== "token") {
        return storedListInvalid(c);
      }
      // A list stored before the size cap may be larger than a new one, and
      // must stay updatable at its own length.
      const token = readTokenStatusList(
        data.jwt,
        Math.max(
          MAX_DECOMPRESSED_LIST_BYTES,
          (stored.entries * stored.bits) / 8,
        ),
      );
      if (token === undefined) {
        return c.json({ error: "Invalid status list JWT" }, 400);
      }

      if (stored.bits !== token.bits) {
        return c.json({ error: "bits cannot be changed after creation" }, 400);
      }
      // Issued tokens point into the list by index: a shorter list would
      // leave them out of range.
      if (stored.entries !== token.entries) {
        return c.json(
          {
            error: "number of entries in lst cannot be changed after creation",
          },
          400,
        );
      }

      statusList = data.jwt;
      meta = { format: "token", ...token };
    } else {
      const change =
        stored.format === "bitstring"
          ? immutableSubjectChange(stored.subjects, data.vc.subjects)
          : "Payload format does not match stored format";
      if (change) {
        return c.json({ error: change }, 400);
      }

      statusList = JSON.stringify(data.vc.credential);
      meta = bitstringListMeta(data.vc.subjects);
    }

    const updated = await updateStatusList(
      listId,
      statusList,
      serializeListMeta(meta),
      expectedVersion,
    );
    if (!updated) {
      // Another write changed the list after it was read above.
      return c.json({ error: "Status list has been modified" }, 412);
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

  const meta = await listMetaFor(row);
  let cacheControl = "no-store";
  if (meta?.format === "bitstring") {
    cacheControl = cacheControlForTtl(meta.ttlMs);
  } else if (meta?.format === "token") {
    cacheControl = tokenCacheControl(meta);
  }

  const headers = {
    "Cache-Control": cacheControl,
    ETag: etag(row.version),
  };

  // A verifier whose cached copy is still current gets 304 without the body
  // (RFC 9110 section 15.4.5), so a refresh after max-age costs no download.
  if (ifNoneMatchMatches(c.req.header("if-none-match"), row.version)) {
    return c.body(null, 304, headers);
  }

  return c.body(row.status_list, 200, {
    ...headers,
    "Content-Type":
      row.format === "bitstring" ? BITSTRING_CONTENT_TYPE : TOKEN_CONTENT_TYPE,
  });
});

export { app as statusListsRoute };
