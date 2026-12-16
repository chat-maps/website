// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy of a goblin sidecar (#333, step 3: tools/goblin/kinds.mjs): which
// records it holds, and the kind each is filed under.
import { THEMES, PIECE, MAX_PIECES, themeOf } from "./themes.js";

/** The themes it copies: poi, land and routes (what a big box's query mostly wants). */
export const KINDS_IN = new Set(["poi", "land", "routes"].map((t) => THEMES.indexOf(t)));
/** Whether it holds a record: one of those themes'. (The rest, a road that's a park
 *  say, a query reads from the tiles.) */
export const inKinds = (r) => KINDS_IN.has(themeOf(r));
/** The theme bits of what it holds, poi's pieces' too: a query that reads it reads the
 *  tiles for the others. */
export const KINDS_BITS = [...KINDS_IN].reduce((b, i) => b | (1 << i), 0) | (((1 << MAX_PIECES) - 1) << PIECE);

// A record's kind: its first tag of these, as "key=value"; "~" if none.
const KEYS = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse", "natural", "waterway", "boundary", "route", "type", "aeroway", "piste:type", "golf", "power", "barrier"];
export function kindOf(r) {
  for (const k of KEYS) if (k in r.tags) return `${k}=${r.tags[k]}`;
  return "~";
}
