import { gunzipSync } from "node:zlib";
import { getListFromStatusListJWT } from "@sd-jwt/jwt-status-list";
import {
  getStatusListById,
  insertStatusList,
  type StatusListFormat,
  updateStatusList,
} from "@status-list-server/db";
import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import { apiKeyAuth } from "../middleware/api-key";

const app = new Hono();

const uuidSchema = z.uuid();

const TOKEN_CONTENT_TYPE = "application/statuslist+jwt";
const BITSTRING_CONTENT_TYPE = "application/ld+json";

const VCDM_V2_CONTEXT = "https://www.w3.org/ns/credentials/v2";

const MIN_STATUS_ENTRIES = 131072;
const MAX_ENCODED_LIST_LENGTH = 2 * 1024 * 1024;
const MAX_DECOMPRESSED_LIST_LENGTH = 1024 * 1024;

const getDecodedEncodedList = (encodedList: string): Buffer | undefined => {
  if (!encodedList.startsWith("u")) {
    return undefined;
  }

  if (encodedList.length > MAX_ENCODED_LIST_LENGTH) {
    return undefined;
  }

  try {
    return gunzipSync(Buffer.from(encodedList.slice(1), "base64url"), {
      maxOutputLength: MAX_DECOMPRESSED_LIST_LENGTH,
    });
  } catch {
    return undefined;
  }
};

const toArray = (value: string | string[]): string[] =>
  Array.isArray(value) ? value : [value];

const typeSchema = z.union([z.string(), z.array(z.string())]);
const statusPurposeSchema = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
]);
const statusMessageSchema = z.looseObject({
  status: z.string().regex(/^0x[0-9a-fA-F]+$/),
  message: z.string().min(1),
});

const bitstringCredentialSubjectSchema = z
  .looseObject({
    id: z.string().optional(),
    type: typeSchema,
    statusPurpose: statusPurposeSchema,
    encodedList: z.string().min(1),
    statusSize: z.number().int().positive().optional(),
    ttl: z.number().int().positive().optional(),
    statusMessages: z.array(statusMessageSchema).optional(),
  })
  .refine((subject) => toArray(subject.type).includes("BitstringStatusList"), {
    message: "credentialSubject.type must include 'BitstringStatusList'",
  })
  .refine(
    (subject) => {
      const raw = getDecodedEncodedList(subject.encodedList);
      return (
        raw !== undefined &&
        raw.length * 8 >= MIN_STATUS_ENTRIES * (subject.statusSize ?? 1)
      );
    },
    {
      message:
        "encodedList must be a multibase 'u' base64url gzip of at most 1 MiB with at least 131072 / statusSize entries",
      path: ["encodedList"],
    },
  )
  .refine(
    (subject) => {
      if (!subject.statusMessages) {
        return true;
      }

      const possibleStatuses = 2 ** (subject.statusSize ?? 1);
      const statuses = new Set(
        subject.statusMessages.map((entry) =>
          Number.parseInt(entry.status.slice(2), 16),
        ),
      );

      return (
        subject.statusMessages.length === possibleStatuses &&
        statuses.size === possibleStatuses &&
        [...statuses].every(
          (status) => status >= 0 && status < possibleStatuses,
        )
      );
    },
    {
      message:
        "statusMessages must contain exactly one entry for each possible status value",
      path: ["statusMessages"],
    },
  )
  .refine(
    (subject) => {
      if (!toArray(subject.statusPurpose).includes("message")) {
        return true;
      }

      return (
        subject.statusSize !== undefined && subject.statusMessages !== undefined
      );
    },
    {
      message: 'statusPurpose "message" requires statusSize and statusMessages',
      path: ["statusPurpose"],
    },
  );

const bitstringStatusListCredentialSchema = z
  .looseObject({
    "@context": z.union([z.string(), z.array(z.string())]),
    id: z.string().optional(),
    type: typeSchema,
    issuer: z.union([z.string(), z.looseObject({ id: z.string() })]),
    validFrom: z.string().optional(),
    validUntil: z.string().optional(),
    credentialSubject: z.union([
      bitstringCredentialSubjectSchema,
      z.array(bitstringCredentialSubjectSchema).min(1),
    ]),
  })
  .refine((vc) => toArray(vc.type).includes("BitstringStatusListCredential"), {
    message: "type must include 'BitstringStatusListCredential'",
  })
  .refine((vc) => toArray(vc["@context"]).includes(VCDM_V2_CONTEXT), {
    message: `@context must include '${VCDM_V2_CONTEXT}'`,
  });

type BitstringStatusListCredential = z.infer<
  typeof bitstringStatusListCredentialSchema
>;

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

const getSubjects = (vc: BitstringStatusListCredential) =>
  Array.isArray(vc.credentialSubject)
    ? vc.credentialSubject
    : [vc.credentialSubject];

const getStatusSizes = (vc: BitstringStatusListCredential): number[] =>
  getSubjects(vc).map((subject) => subject.statusSize ?? 1);

const sameStatusSizes = (left: number[], right: number[]): boolean =>
  left.length === right.length &&
  left.every((statusSize, index) => statusSize === right[index]);

type IfMatch = { kind: "version"; version: number } | { kind: "any" };

const parseIfMatch = (header: string | undefined): IfMatch | undefined => {
  if (!header) {
    return undefined;
  }

  const value = header.trim();
  if (value === "*") {
    return { kind: "any" };
  }

  const match = value.match(/^"(\d+)"$/);
  if (!match) {
    return undefined;
  }

  const version = Number(match[1]);
  if (!Number.isSafeInteger(version)) {
    return undefined;
  }

  return { kind: "version", version };
};

const etag = (version: number): string => `"${version}"`;

const createdHeaders = (id: string) => ({
  ETag: etag(0),
  Location: `/status-lists/${id}`,
});

const getCacheControl = (vc: BitstringStatusListCredential): string => {
  const ttls = getSubjects(vc)
    .map((subject) => subject.ttl)
    .filter((ttl): ttl is number => ttl !== undefined);

  if (ttls.length === 0) {
    return "no-store";
  }

  return `public, max-age=${Math.floor(Math.min(...ttls) / 1000)}`;
};

const getBitstringCacheControl = (statusList: string): string => {
  try {
    const parsed = bitstringStatusListCredentialSchema.safeParse(
      JSON.parse(statusList),
    );
    return parsed.success ? getCacheControl(parsed.data) : "no-store";
  } catch {
    return "no-store";
  }
};

// POST /status-lists
app.post(
  "/",
  apiKeyAuth,
  validator("json", (value, c) => {
    const result = createStatusListSchema.safeParse(value);
    if (!result.success) {
      return c.json({ error: result.error.issues }, 400);
    }
    return result.data;
  }),
  async (c) => {
    const data = c.req.valid("json");

    if ("jwt" in data) {
      try {
        getListFromStatusListJWT(data.jwt);
      } catch {
        return c.json({ error: "Invalid status list JWT" }, 400);
      }

      await insertStatusList({
        id: data.id,
        status_list: data.jwt,
        format: "token",
      });

      return c.json({ id: data.id }, 201, createdHeaders(data.id));
    }

    await insertStatusList({
      id: data.id,
      status_list: JSON.stringify(data.vc),
      format: "bitstring",
    });

    return c.json({ id: data.id }, 201, createdHeaders(data.id));
  },
);

// PATCH /status-lists/:list_id
app.patch(
  "/:list_id",
  apiKeyAuth,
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

    const data = c.req.valid("json");

    const row = await getStatusListById(listId);

    if (!row) {
      return c.json({ error: "Not found" }, 404);
    }

    const ifMatchHeader = c.req.header("if-match");
    const ifMatch = parseIfMatch(ifMatchHeader);
    if (ifMatchHeader && ifMatch === undefined) {
      return c.json({ error: "Invalid If-Match header" }, 400);
    }
    if (ifMatch?.kind === "version" && ifMatch.version !== row.version) {
      return c.json({ error: "Status list has been modified" }, 412);
    }
    const expectedVersion =
      ifMatch?.kind === "version" ? ifMatch.version : undefined;

    const payloadFormat: StatusListFormat =
      "jwt" in data ? "token" : "bitstring";

    if (row.format !== payloadFormat) {
      return c.json(
        { error: "Payload format does not match stored format" },
        400,
      );
    }

    if ("jwt" in data) {
      let existingBits: number;
      let newBits: number;
      try {
        existingBits = getListFromStatusListJWT(
          row.status_list,
        ).getBitsPerStatus();
        newBits = getListFromStatusListJWT(data.jwt).getBitsPerStatus();
      } catch {
        return c.json({ error: "Invalid status list JWT" }, 400);
      }

      if (existingBits !== newBits) {
        return c.json({ error: "bits cannot be changed after creation" }, 400);
      }

      const updated = await updateStatusList(listId, data.jwt, expectedVersion);
      if (!updated) {
        return c.json({ error: "Status list has been modified" }, 412);
      }

      return c.json({ id: listId }, 200, { ETag: etag(updated.version) });
    }

    let storedStatusSizes: number[] | undefined;
    try {
      const stored = bitstringStatusListCredentialSchema.safeParse(
        JSON.parse(row.status_list),
      );
      storedStatusSizes = stored.success
        ? getStatusSizes(stored.data)
        : undefined;
    } catch {
      storedStatusSizes = undefined;
    }

    if (
      storedStatusSizes !== undefined &&
      !sameStatusSizes(storedStatusSizes, getStatusSizes(data.vc))
    ) {
      return c.json(
        { error: "statusSize cannot be changed after creation" },
        400,
      );
    }

    const updated = await updateStatusList(
      listId,
      JSON.stringify(data.vc),
      row.version,
    );
    if (!updated) {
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

  if (row.format === "bitstring") {
    return c.body(row.status_list, 200, {
      "Content-Type": BITSTRING_CONTENT_TYPE,
      "Cache-Control": getBitstringCacheControl(row.status_list),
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
