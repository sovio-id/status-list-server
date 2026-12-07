import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { MAX_DECOMPRESSED_LIST_BYTES, MAX_ENCODED_LIST_CHARS } from "./limits";

export const VCDM_V2_CONTEXT = "https://www.w3.org/ns/credentials/v2";

/**
 * Minimum number of entries (not bits) in a Bitstring Status List.
 * W3C Bitstring Status List v1.0, section 3.2 step 9: the bitstring length
 * divided by statusSize must be at least this value.
 */
export const MIN_STATUS_LIST_ENTRIES = 131072;

const toArray = <T>(value: T | T[]): T[] =>
  Array.isArray(value) ? value : [value];

type DecodedLength =
  | { ok: true; bits: number }
  | { ok: false; reason: "encoding" | "too_large" };

const decodedBitLength = (encodedList: string): DecodedLength => {
  if (!encodedList.startsWith("u")) {
    return { ok: false, reason: "encoding" };
  }

  try {
    const raw = gunzipSync(Buffer.from(encodedList.slice(1), "base64url"), {
      maxOutputLength: MAX_DECOMPRESSED_LIST_BYTES,
    });
    return { ok: true, bits: raw.length * 8 };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      ok: false,
      reason: code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "encoding",
    };
  }
};

const typeSchema = z.union([z.string(), z.array(z.string())]);

const statusPurposeSchema = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
]);

const statusMessageSchema = z.looseObject({
  status: z.string().min(1),
  message: z.string().min(1),
});

const bitstringCredentialSubjectSchema = z
  .looseObject({
    id: z.string().optional(),
    type: typeSchema,
    statusPurpose: statusPurposeSchema,
    encodedList: z.string().min(1).max(MAX_ENCODED_LIST_CHARS),
    statusSize: z.number().int().positive().optional(),
    statusMessages: z.array(statusMessageSchema).min(1).optional(),
    ttl: z.number().int().positive().optional(),
  })
  .superRefine((subject, ctx) => {
    if (!toArray(subject.type).includes("BitstringStatusList")) {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: "credentialSubject.type must include 'BitstringStatusList'",
      });
    }

    if (toArray(subject.statusPurpose).includes("message")) {
      if (subject.statusSize === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["statusSize"],
          message: "statusSize is required when statusPurpose is 'message'",
        });
      }
      if (subject.statusMessages === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["statusMessages"],
          message: "statusMessages is required when statusPurpose is 'message'",
        });
      }
    }

    const decoded = decodedBitLength(subject.encodedList);
    if (!decoded.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["encodedList"],
        message:
          decoded.reason === "too_large"
            ? `encodedList decompresses to more than ${MAX_DECOMPRESSED_LIST_BYTES} bytes`
            : "encodedList must be a multibase 'u' base64url gzip",
      });
      return;
    }

    const statusSize = subject.statusSize ?? 1;
    if (Math.floor(decoded.bits / statusSize) < MIN_STATUS_LIST_ENTRIES) {
      ctx.addIssue({
        code: "custom",
        path: ["encodedList"],
        message: `encodedList must contain at least ${MIN_STATUS_LIST_ENTRIES} entries of statusSize ${statusSize}`,
      });
    }
  });

export const bitstringStatusListCredentialSchema = z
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

/**
 * The fields of each credentialSubject that matter after creation. Read
 * without decompressing encodedList, so it is cheap on stored rows.
 */
export type SubjectMeta = {
  statusSize: number;
  purposes: string[];
  ttl?: number;
};

const subjectMetaSchema = z.looseObject({
  statusPurpose: statusPurposeSchema,
  statusSize: z.number().int().positive().optional(),
  ttl: z.number().int().positive().optional(),
});

const credentialMetaSchema = z.looseObject({
  credentialSubject: z.union([
    subjectMetaSchema,
    z.array(subjectMetaSchema).min(1),
  ]),
});

export const readSubjectMeta = (vc: unknown): SubjectMeta[] | undefined => {
  const parsed = credentialMetaSchema.safeParse(vc);
  if (!parsed.success) {
    return undefined;
  }

  return toArray(parsed.data.credentialSubject).map((subject) => ({
    statusSize: subject.statusSize ?? 1,
    purposes: [...toArray(subject.statusPurpose)].sort(),
    ttl: subject.ttl,
  }));
};

export const readStoredSubjectMeta = (
  statusList: string,
): SubjectMeta[] | undefined => {
  try {
    return readSubjectMeta(JSON.parse(statusList));
  } catch {
    return undefined;
  }
};

/**
 * Compares stored and incoming subjects and returns an error message for
 * the first immutable field that differs, or undefined when they agree.
 */
export const immutableSubjectChange = (
  stored: SubjectMeta[],
  incoming: SubjectMeta[],
): string | undefined => {
  if (stored.length !== incoming.length) {
    return "number of credentialSubject entries cannot be changed after creation";
  }

  for (const [index, before] of stored.entries()) {
    const after = incoming[index] as SubjectMeta;
    if (before.statusSize !== after.statusSize) {
      return "statusSize cannot be changed after creation";
    }
    if (before.purposes.join("\n") !== after.purposes.join("\n")) {
      return "statusPurpose cannot be changed after creation";
    }
  }

  return undefined;
};

/** Shortest ttl in milliseconds across subjects, or null when none has one. */
export const shortestTtl = (subjects: SubjectMeta[]): number | null => {
  const ttls = subjects
    .map((subject) => subject.ttl)
    .filter((ttl): ttl is number => ttl !== undefined);
  return ttls.length === 0 ? null : Math.min(...ttls);
};

/**
 * Cache-Control value for a bitstring list. ttl is in milliseconds
 * (section 2.2). Without a ttl the response is not cached.
 */
export const cacheControlForTtl = (ttlMs: number | null): string =>
  ttlMs === null ? "no-store" : `public, max-age=${Math.floor(ttlMs / 1000)}`;
