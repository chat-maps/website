/** The id of the normalization below, stored in every index file. */
export const NORMALIZATION = "nfkd-lower-nomarks-alnum-1";

/**
 * The form keys and queries are compared in: decomposed, lowercased, with
 * accents (combining marks) and every other character that is not a letter
 * or digit removed.
 * "St. Albert" → "stalbert", "Zürich" → "zurich", "東京" → "東京".
 */
export function normalize(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}
