// SPDX-License-Identifier: AGPL-3.0-only
// What a query would read, said before it's read: so a big box is refused, or offered
// in parts, by what its query reads (with the by-kind copy, much less than its tiles).
import { hintsOf } from "./themes.js";
import { makeFilter } from "../shared/filters.js";

/** What a query with this filter (js/shared/filters.js makeFilter's) would read in the box,
 *  on an open goblin sidecar: its plan's bytes (js/goblin/index.js query's plan) and what
 *  saying them read (heads or columns, the copy's directories). */
export async function planned(goblin, bbox, filter) {
  return (await plannedBy(goblin, bbox, filter)).bytes;
}

/** The same, and where its bytes go: { bytes, themes: { theme: bytes of its chunks } }
 *  (poi's pieces as poi; besides them, the heads or columns, and the copy's blocks).
 *  opts: the query's own (coarseShapes, minArea). */
export async function plannedBy(goblin, bbox, filter, opts = {}) {
  const { bytes, themes = {}, stats } = await goblin.query({ bbox, filter: makeFilter(filter), ...hintsOf(filter), ...opts, plan: true });
  return { bytes: bytes + stats.bytes, themes };
}

/** A box's size, at once: { tiles, bytes, plans }, plans (plannedBy's, one per filter)
 *  only where the box is big: more tiles than `over.tiles`, or `over.bytes` or more. */
export async function sized(goblin, bbox, filters = [], over = {}) {
  const [tiles, bytes] = await Promise.all([goblin.tilesFor(bbox).then((t) => t.length), goblin.tileBytes(bbox)]);
  const big = tiles > (over.tiles ?? Infinity) || bytes >= (over.bytes ?? Infinity);
  return { tiles, bytes, plans: big ? await Promise.all(filters.map((f) => plannedBy(goblin, bbox, f))) : undefined };
}
