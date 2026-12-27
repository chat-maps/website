// SPDX-License-Identifier: AGPL-3.0-only
// A query's CTEs that are drawn beside its rows (#1287): those named layer_…, as in
// with layer_river as (select shape from pois where …) select … from pois d, layer_river r …
// Each is asked again by itself, with the CTEs it may read: the SQL as written up to the end
// of its with, and select * of it. (SQLite doesn't run a CTE that nothing reads.) No DOM.

// Its words, quoted names and marks, each { s, end }; not its comments.
function* tokens(sql) {
  const re = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\[[^\]]*(?:\]|$)|[\p{L}\p{N}_$]+|\S/gu;
  for (const { 0: s, index } of sql.matchAll(re)) if (!s.startsWith("--") && !s.startsWith("/*")) yield { s, end: index + s.length };
}
const unquoted = (s) => (/^["`[]/.test(s) ? s.slice(1, -1).replaceAll(s[0] === "[" ? "]" : s[0].repeat(2), s[0] === "[" ? "]" : s[0]) : s);

/** [{ name, sql }]: each layer's name (layer_river_banks: "river banks") and the SQL of its
 *  rows. None where the query isn't a with … select. */
export function layerQueries(sql) {
  const ks = [...tokens(sql)], is = (i, w) => ks[i]?.s.toLowerCase() === w;
  // (The statement that gives rows, after any that make something: a view, say.)
  let i = 0;
  while (i < ks.length && !is(i, "with")) { while (i < ks.length && ks[i].s !== ";") i++; i++; }
  if (!is(i, "with")) return [];
  i++;
  // (Unless recursive is a CTE's name.)
  if (is(i, "recursive") && !is(i + 1, "as") && ks[i + 1]?.s !== "(") i++;
  // Past the bracket that closes the one at i.
  const past = (i) => { let depth = 0; for (; i < ks.length; i++) { if (ks[i].s === "(") depth++; else if (ks[i].s === ")" && !--depth) return i + 1; } return Infinity; };
  const names = [];
  let end;
  for (;;) {
    const name = ks[i++]?.s;
    if (ks[i]?.s === "(") i = past(i);
    if (!is(i, "as")) return [];
    i++;
    if (is(i, "not")) i++;
    if (is(i, "materialized")) i++;
    if (ks[i]?.s !== "(") return [];
    i = past(i);
    if (i >= ks.length) return [];
    names.push(name);
    end = ks[i - 1].end;
    if (ks[i].s !== ",") break;
    i++;
  }
  if (!is(i, "select") && !is(i, "values")) return [];
  return names.map((n) => ({ n, name: /^layer_(.*)$/is.exec(unquoted(n))?.[1].replaceAll("_", " ").trim() })).filter((l) => l.name)
    .map(({ n, name }) => ({ name, sql: `${sql.slice(0, end)}\nselect * from ${n}` }));
}
