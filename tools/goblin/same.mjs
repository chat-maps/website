// A tile's round trip, checked (tools/goblin/themed.mjs, kinds.mjs).
import { isDeepStrictEqual } from "node:util";

// The round trip's check: the decoded records equal the stored ones, as JSON data (key
// order aside; -0 is 0). Should that fail, isDeepStrictEqual has the last word.
function same(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  let n = 0;
  for (const k in a) { if (!Object.hasOwn(b, k) || !same(a[k], b[k])) return false; n++; }
  for (const k in b) n--;
  return n === 0;
}
export const sameRecords = (back, want) => same(back, want) || isDeepStrictEqual(back, want);
