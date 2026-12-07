export type IfMatch =
  | { kind: "absent" }
  | { kind: "any" }
  | { kind: "tags"; versions: number[] }
  | { kind: "invalid" };

const ENTITY_TAG = /^(W\/)?"([\x21\x23-\x7e\x80-\xff]*)"$/;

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

  const value = header.trim();
  if (value === "*") {
    return { kind: "any" };
  }

  const versions: number[] = [];
  for (const part of value.split(",")) {
    const match = part.trim().match(ENTITY_TAG);
    if (!match) {
      return { kind: "invalid" };
    }

    const [, weak, opaque] = match;
    if (weak || !opaque || !/^\d+$/.test(opaque)) {
      continue;
    }

    const version = Number(opaque);
    if (Number.isSafeInteger(version)) {
      versions.push(version);
    }
  }

  return { kind: "tags", versions };
};

export const etag = (version: number): string => `"${version}"`;
