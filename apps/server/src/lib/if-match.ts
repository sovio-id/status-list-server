export type IfMatch =
  | { kind: "absent" }
  | { kind: "any" }
  | { kind: "tags"; versions: number[] }
  | { kind: "invalid" };

type EntityTag = { weak: boolean; opaque: string };

// entity-tag = [ "W/" ] DQUOTE *etagc DQUOTE, where etagc may include ","
// (RFC 9110 section 8.8.3), so a list cannot be split on commas.
const ENTITY_TAG = /(W\/)?"([\x21\x23-\x7e\x80-\xff]*)"/y;
const LIST_SEPARATOR = /[ \t]*(?:,[ \t]*)*/y;

/**
 * Parses a comma-separated list of entity tags (`#entity-tag`). Empty list
 * elements are allowed, as RFC 9110 section 5.6.1 requires. Returns
 * undefined when the value is not such a list.
 */
const parseEntityTags = (value: string): EntityTag[] | undefined => {
  const tags: EntityTag[] = [];
  let position = 0;

  while (true) {
    LIST_SEPARATOR.lastIndex = position;
    const separator = LIST_SEPARATOR.exec(value)?.[0] ?? "";
    position = LIST_SEPARATOR.lastIndex;
    if (position >= value.length) {
      break;
    }

    // Tags after the first must be separated by a comma.
    if (tags.length > 0 && !separator.includes(",")) {
      return undefined;
    }

    ENTITY_TAG.lastIndex = position;
    const match = ENTITY_TAG.exec(value);
    if (!match) {
      return undefined;
    }
    tags.push({ weak: match[1] !== undefined, opaque: match[2] ?? "" });
    position = ENTITY_TAG.lastIndex;
  }

  return tags.length > 0 ? tags : undefined;
};

const versionOf = (opaque: string): number | undefined => {
  if (!/^\d+$/.test(opaque)) {
    return undefined;
  }
  const version = Number(opaque);
  return Number.isSafeInteger(version) ? version : undefined;
};

/**
 * Parses an If-Match header (RFC 9110 section 13.1.1).
 *
 * If-Match uses strong comparison, so weak tags (`W/"1"`) are valid syntax
 * but never match. Strong tags that are not a version number are also kept
 * out of `versions`. Both cases lead to 412, not 400.
 */
export const parseIfMatch = (header: string | undefined): IfMatch => {
  if (header === undefined) {
    return { kind: "absent" };
  }

  if (header.trim() === "*") {
    return { kind: "any" };
  }

  const tags = parseEntityTags(header);
  if (!tags) {
    return { kind: "invalid" };
  }

  const versions = tags
    .filter((tag) => !tag.weak)
    .map((tag) => versionOf(tag.opaque))
    .filter((version): version is number => version !== undefined);
  return { kind: "tags", versions };
};

/**
 * True when an If-None-Match header matches the current version, so a GET
 * can answer 304 (RFC 9110 section 13.1.2). If-None-Match uses weak
 * comparison: `W/"1"` matches version 1. A malformed header never matches,
 * so the full response is sent.
 */
export const ifNoneMatchMatches = (
  header: string | undefined,
  version: number,
): boolean => {
  if (header === undefined) {
    return false;
  }
  if (header.trim() === "*") {
    return true;
  }
  return (parseEntityTags(header) ?? []).some(
    (tag) => versionOf(tag.opaque) === version,
  );
};

export const etag = (version: number): string => `"${version}"`;
