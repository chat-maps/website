// SPDX-License-Identifier: AGPL-3.0-only
// What a query's reads went on, for Details: its huge shapes (a country's, a long route's: each
// a read of its own), by what became of them, with the biggest named, then the rest.

/** Lines, the most bytes first: none if it asked for no huge shape. shapes: the engine's
 *  (js/sqlwasm/engine.js shapes()); bytes: all it read; size: bytes as text. */
export function readLines(shapes, bytes, size) {
  const { needed, missed, used } = shapes || {};
  const line = (s, what) => {
    if (!s?.n) return null;
    const more = s.n - s.top.length;
    const names = s.top.map(([name, n]) => (s.n > 1 ? `${name} ${size(n)}` : name)).join(", ");
    return { bytes: s.bytes, text: `${size(s.bytes)}: ${s.n.toLocaleString("en")} huge shape${s.n === 1 ? "" : "s"} ${what} (${names}${more ? `, and ${more.toLocaleString("en")} more` : ""})` };
  };
  const huge = [line(needed, "needed, and not read"), line(missed, "that didn't match"), line(used, "used")].filter(Boolean);
  if (!huge.length) return [];
  const rest = bytes - (missed?.bytes || 0) - (used?.bytes || 0);
  if (rest > 0) huge.push({ bytes: rest, text: `${size(rest)}: everything else read` });
  return huge.sort((a, b) => b.bytes - a.bytes).map((l) => l.text);
}
