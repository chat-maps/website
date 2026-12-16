// SPDX-License-Identifier: AGPL-3.0-only
// The by-kind copy of a goblin sidecar (#333, step 3: tools/goblin/kinds.mjs): which
// records it holds, and the kind each is filed under.
import { THEMES, PLACE_KEYS, themeOf } from "./themes.js";

/** The themes it copies: poi, land and routes (what a big box's query mostly wants). */
export const KINDS_IN = new Set(["poi", "land", "routes"].map((t) => THEMES.indexOf(t)));
/** Whether it holds a record: one of those themes', or a place (a road that's a park,
 *  or a marketplace) of any. */
export const inKinds = (r) => KINDS_IN.has(themeOf(r)) || PLACE_KEYS.some((k) => k in r.tags);

// A record's kind: its first tag of these, as "key=value"; "~" if none.
const KEYS = ["amenity", "shop", "tourism", "leisure", "office", "craft", "healthcare", "club", "historic", "sport", "emergency", "public_transport", "man_made", "military", "landuse", "natural", "waterway", "boundary", "route", "type", "aeroway", "piste:type", "golf", "power", "barrier"];
export function kindOf(r) {
  for (const k of KEYS) if (k in r.tags) return `${k}=${r.tags[k]}`;
  return "~";
}
