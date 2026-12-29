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
 * Upper bound for decompressing a token list already stored, done once per
 * row to save its metadata. Lists written before MAX_DECOMPRESSED_LIST_BYTES
 * existed may be larger.
 */
export const MAX_STORED_LIST_BYTES = 64 * 1024 * 1024;

/**
 * Upper bound for the lists each server keeps in memory (see list-cache.ts).
 * It holds about 2,000 lists of 131,072 random one-bit entries, or more when
 * most entries are the same, as they compress better.
 */
export const MAX_CACHED_BYTES = 64 * 1024 * 1024;

/**
 * Upper bound for the number of credentialSubject entries in one
 * BitstringStatusListCredential. One subject can carry several purposes,
 * so real lists use one or two.
 */
export const MAX_CREDENTIAL_SUBJECTS = 8;

/**
 * Upper bound for the bytes decompressed while handling one request, summed
 * over every list it carries. Each list is also capped at
 * MAX_DECOMPRESSED_LIST_BYTES, so this limits how much inflating one
 * request can make the server do on the event loop.
 */
export const MAX_DECOMPRESSED_REQUEST_BYTES = 4 * 1024 * 1024;
