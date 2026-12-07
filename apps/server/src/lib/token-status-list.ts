import { inflateSync } from "node:zlib";
import { MAX_DECOMPRESSED_LIST_BYTES, MAX_ENCODED_LIST_CHARS } from "./limits";

const ALLOWED_BITS = new Set([1, 2, 4, 8]);

type TokenStatusListClaim = { bits: number; lst: string };

const readStatusListClaim = (jwt: string): TokenStatusListClaim | undefined => {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return undefined;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return undefined;
  }

  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const claim = (payload as { status_list?: unknown }).status_list;
  if (typeof claim !== "object" || claim === null) {
    return undefined;
  }

  const { bits, lst } = claim as { bits?: unknown; lst?: unknown };
  if (
    typeof bits !== "number" ||
    !ALLOWED_BITS.has(bits) ||
    typeof lst !== "string" ||
    lst.length === 0
  ) {
    return undefined;
  }

  return { bits, lst };
};

/**
 * Returns `bits` from a status list JWT without decompressing the list.
 * Use for rows that were already validated when they were stored.
 */
export const readTokenStatusListBits = (jwt: string): number | undefined =>
  readStatusListClaim(jwt)?.bits;

/**
 * Validates a status list JWT supplied by a client and returns its `bits`.
 * The list is inflated with a hard output cap, so a compression bomb is
 * rejected instead of being expanded in memory. The signature is not
 * checked here.
 */
export const validateTokenStatusListJwt = (jwt: string): number | undefined => {
  const claim = readStatusListClaim(jwt);
  if (!claim || claim.lst.length > MAX_ENCODED_LIST_CHARS) {
    return undefined;
  }

  try {
    const raw = inflateSync(Buffer.from(claim.lst, "base64url"), {
      maxOutputLength: MAX_DECOMPRESSED_LIST_BYTES,
    });
    return raw.length > 0 ? claim.bits : undefined;
  } catch {
    return undefined;
  }
};
