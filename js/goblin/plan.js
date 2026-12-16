// SPDX-License-Identifier: AGPL-3.0-only
// What a query would read, said before it's read: so a big box is refused, or offered
// in parts, by what its query reads (with the by-kind copy, much less than its tiles).
import { hintsOf } from "./themes.js";
import { makeFilter } from "../core/filters.js";

/** What a query with this filter (js/core/filters.js makeFilter's) would read in the box,
 *  on an open goblin sidecar: its plan's bytes (js/goblin/index.js query's plan) and what
 *  saying them read (heads or columns, the copy's directories). */
export async function planned(goblin, bbox, filter) {
  const { bytes, stats } = await goblin.query({ bbox, filter: makeFilter(filter), ...hintsOf(filter), plan: true });
  return bytes + stats.bytes;
}
