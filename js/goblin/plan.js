// SPDX-License-Identifier: AGPL-3.0-only
// What a query would read, said before it's read: so a big box is refused, or offered
// in parts, by what its query reads (with the by-kind copy, much less than its tiles).
import { hintsOf } from "./themes.js";
import { makeFilter } from "../core/filters.js";

/** What a query with this filter (js/core/filters.js makeFilter's) would read in the box,
 *  on an open goblin sidecar: its plan's bytes (js/goblin/index.js query's plan) and what
 *  saying them read (heads or columns, the copy's directories). */
export async function planned(goblin, bbox, filter) {
  return (await plannedBy(goblin, bbox, filter)).bytes;
}

/** The same, and where its bytes go: { bytes, themes: { theme: bytes of its chunks } }
 *  (poi's pieces as poi; besides them, the heads or columns, and the copy's blocks). */
export async function plannedBy(goblin, bbox, filter) {
  const { bytes, themes = {}, stats } = await goblin.query({ bbox, filter: makeFilter(filter), ...hintsOf(filter), plan: true });
  return { bytes: bytes + stats.bytes, themes };
}
