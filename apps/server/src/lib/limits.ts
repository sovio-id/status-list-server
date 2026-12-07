/**
 * Upper bound for a POST/PATCH request body. Requests above this are
 * rejected with 413 before the body is parsed.
 */
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Upper bound for a decompressed status list (gzip for bitstring lists,
 * zlib for token lists). 1 MiB holds 8,388,608 one-bit entries. Anything
 * larger is rejected instead of being inflated, so a small compressed
 * payload cannot expand into hundreds of MB of memory.
 */
export const MAX_DECOMPRESSED_LIST_BYTES = 1024 * 1024;

/**
 * Upper bound for the base64url text of a compressed list, checked before
 * decoding.
 */
export const MAX_ENCODED_LIST_CHARS = Math.ceil(
  (MAX_REQUEST_BODY_BYTES * 4) / 3,
);
