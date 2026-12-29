import { inflateSync } from "node:zlib";
import { MAX_DECOMPRESSED_LIST_BYTES } from "./limits";

const ALLOWED_BITS = new Set([1, 2, 4, 8]);

/**
 * What the server needs from a Status List Token: `bits` and the number of
 * entries cannot change after creation; `ttl` and `exp` (seconds) say how
 * long the token may be cached.
 */
export type TokenListMeta = {
  bits: number;
  entries: number;
  ttl?: number;
  exp?: number;
};

type TokenStatusListClaims = {
  bits: number;
  lst: string;
  ttl?: number;
  exp?: number;
};

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;

const readClaims = (jwt: string): TokenStatusListClaims | undefined => {
  // Never valid in a JWT, and PostgreSQL cannot store it in a text column.
  if (jwt.includes("\0")) {
    return undefined;
  }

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

  const {
    status_list: claim,
    ttl,
    exp,
  } = payload as {
    status_list?: unknown;
    ttl?: unknown;
    exp?: unknown;
  };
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

  return { bits, lst, ttl: positiveNumber(ttl), exp: positiveNumber(exp) };
};

/**
 * Reads a Status List Token and decodes its list. The list is inflated with
 * a hard output cap (`maxBytes`), so a compression bomb is rejected instead
 * of being expanded in memory. The signature is not checked here. Returns
 * undefined when the token or its list is malformed or over the cap.
 */
export const readTokenStatusList = (
  jwt: string,
  maxBytes: number = MAX_DECOMPRESSED_LIST_BYTES,
): TokenListMeta | undefined => {
  const claims = readClaims(jwt);
  if (!claims) {
    return undefined;
  }

  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.from(claims.lst, "base64url"), {
      maxOutputLength: maxBytes,
    });
  } catch {
    return undefined;
  }
  if (raw.length === 0) {
    return undefined;
  }

  return {
    bits: claims.bits,
    entries: (raw.length * 8) / claims.bits,
    ttl: claims.ttl,
    exp: claims.exp,
  };
};

/**
 * Cache-Control value for a Status List Token: cacheable for its `ttl`
 * claim, in seconds (draft-ietf-oauth-status-list), but never past `exp`. Without
 * either claim, or once the token has expired, the response is not cached.
 */
export const tokenCacheControl = (
  meta: Pick<TokenListMeta, "ttl" | "exp">,
  nowSeconds: number = Date.now() / 1000,
): string => {
  const lifetimes: number[] = [];
  if (meta.ttl !== undefined) {
    lifetimes.push(meta.ttl);
  }
  if (meta.exp !== undefined) {
    lifetimes.push(meta.exp - nowSeconds);
  }

  const maxAge = Math.floor(Math.min(...lifetimes));
  return lifetimes.length === 0 || maxAge <= 0
    ? "no-store"
    : `public, max-age=${maxAge}`;
};
