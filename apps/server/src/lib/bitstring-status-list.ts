import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  MAX_CREDENTIAL_SUBJECTS,
  MAX_DECOMPRESSED_LIST_BYTES,
  MAX_DECOMPRESSED_REQUEST_BYTES,
  MAX_ENCODED_LIST_CHARS,
} from "./limits";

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
  | { ok: true; bytes: number }
  | { ok: false; reason: "encoding" | "too_large" };

const decodedByteLength = (
  encodedList: string,
  maxBytes: number,
): DecodedLength => {
  if (!encodedList.startsWith("u")) {
    return { ok: false, reason: "encoding" };
  }
  if (maxBytes < 1) {
    return { ok: false, reason: "too_large" };
  }

  try {
    const raw = gunzipSync(Buffer.from(encodedList.slice(1), "base64url"), {
      maxOutputLength: maxBytes,
    });
    return { ok: true, bytes: raw.length };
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
  });

type BitstringCredentialSubject = z.infer<
  typeof bitstringCredentialSubjectSchema
>;

/**
 * The fields of a credentialSubject that cannot change after creation, plus
 * its ttl. `entries` is the number of statuses in the list (decoded bits
 * divided by statusSize); `messages` is statusMessages in a comparable form.
 */
export type SubjectMeta = {
  statusSize: number;
  purposes: string[];
  entries: number;
  messages: string;
  ttl?: number;
};

const subjectMeta = (
  subject: BitstringCredentialSubject,
  bytes: number,
): SubjectMeta => {
  const statusSize = subject.statusSize ?? 1;
  return {
    statusSize,
    purposes: [...toArray(subject.statusPurpose)].sort(),
    entries: Math.floor((bytes * 8) / statusSize),
    messages: JSON.stringify(
      (subject.statusMessages ?? []).map(({ status, message }) => [
        status,
        message,
      ]),
    ),
    ttl: subject.ttl,
  };
};

// Hands the subjects decoded during validation to the transform below.
const decodedSubjects = new WeakMap<object, SubjectMeta[]>();

/**
 * Validates a BitstringStatusListCredential and decodes every encodedList
 * once. Each list may decompress to at most MAX_DECOMPRESSED_LIST_BYTES and
 * all lists together to at most MAX_DECOMPRESSED_REQUEST_BYTES, so one
 * request cannot make the server inflate an unbounded amount of data.
 *
 * Parses to `{ credential, subjects }`: the credential to store and the
 * metadata of each subject, in order.
 */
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
      z
        .array(bitstringCredentialSubjectSchema)
        .min(1)
        .max(MAX_CREDENTIAL_SUBJECTS),
    ]),
  })
  .refine((vc) => toArray(vc.type).includes("BitstringStatusListCredential"), {
    message: "type must include 'BitstringStatusListCredential'",
  })
  .refine((vc) => toArray(vc["@context"]).includes(VCDM_V2_CONTEXT), {
    message: `@context must include '${VCDM_V2_CONTEXT}'`,
  })
  .superRefine((credential, ctx) => {
    const isArray = Array.isArray(credential.credentialSubject);
    const subjects: SubjectMeta[] = [];
    let budget = MAX_DECOMPRESSED_REQUEST_BYTES;

    for (const [index, subject] of toArray(
      credential.credentialSubject,
    ).entries()) {
      const path = isArray
        ? ["credentialSubject", index, "encodedList"]
        : ["credentialSubject", "encodedList"];
      const limit = Math.min(MAX_DECOMPRESSED_LIST_BYTES, budget);
      const decoded = decodedByteLength(subject.encodedList, limit);

      if (!decoded.ok) {
        let message = "encodedList must be a multibase 'u' base64url gzip";
        if (decoded.reason === "too_large") {
          message =
            limit < MAX_DECOMPRESSED_LIST_BYTES
              ? `encodedList values decompress to more than ${MAX_DECOMPRESSED_REQUEST_BYTES} bytes in total`
              : `encodedList decompresses to more than ${MAX_DECOMPRESSED_LIST_BYTES} bytes`;
        }
        ctx.addIssue({ code: "custom", path, message });
        return;
      }

      budget -= decoded.bytes;
      const meta = subjectMeta(subject, decoded.bytes);
      if (meta.entries < MIN_STATUS_LIST_ENTRIES) {
        ctx.addIssue({
          code: "custom",
          path,
          message: `encodedList must contain at least ${MIN_STATUS_LIST_ENTRIES} entries of statusSize ${meta.statusSize}`,
        });
        return;
      }
      subjects.push(meta);
    }

    decodedSubjects.set(credential, subjects);
  })
  // Runs only when every check above passed, so the decoded subjects exist.
  // Issues are raised in superRefine rather than here because a union
  // reports a failing option's own messages only for refinement issues.
  .transform((credential) => ({
    credential,
    subjects: decodedSubjects.get(credential) ?? [],
  }));

/**
 * Reads the subject metadata of a stored credential. The payload was
 * validated when it was written, so failure means the row is corrupt.
 */
export const readStoredSubjectMeta = (
  statusList: string,
): SubjectMeta[] | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(statusList);
  } catch {
    return undefined;
  }
  const result = bitstringStatusListCredentialSchema.safeParse(parsed);
  return result.success ? result.data.subjects : undefined;
};

/**
 * Compares stored and incoming subjects and returns an error message for
 * the first field that differs but cannot change after creation, or
 * undefined when they agree.
 *
 * The number of entries is fixed because issued credentials point into the
 * list by index: a shorter list would leave them out of range. The status
 * messages are fixed because they give each stored value its meaning.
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
    if (before.entries !== after.entries) {
      return "number of entries in encodedList cannot be changed after creation";
    }
    if (before.messages !== after.messages) {
      return "statusMessages cannot be changed after creation";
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
