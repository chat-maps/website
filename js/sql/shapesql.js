// A query's shape functions of pois' shape, asked of shape_bin instead (#814): the same shape as
// whole numbers (shapebin.js), so no GeoJSON is written, sent and parsed for them.
//   line_length(shape), road_length(shape), area(shape), centroid(shape), hull(shape), intersects(shape, …)
//   json_extract(shape, '$.type')  as  shape_type(shape_bin)
//   any of those but intersects of collect(shape)  as  of collect(shape_bin): one shape_bin, its
//     rows' shapes as a collection (#833). A collect(shape) on its own stays GeoJSON: it's drawn.
// SQLite says which columns a query reads, not what for: hence by its text, and only where
// that shape can't be anything but pois' own column; any other is left as it is.
import { tokens, unquote, isWord, isName } from "./sqltokens.js";

const ONE = ["line_length", "road_length", "area", "centroid", "hull"];
const nameOf = (k) => (k?.t === "word" ? k.s : k?.t === "ident" ? unquote(k.s) : "").toLowerCase();
const op = (k, s) => k?.t === "op" && k.s === s;

// The tokens of the select that token i is in (not of those inside it): from the ( it opens
// with, or the start, one arm of a union.
function selectOf(ks, i) {
  let from = i, to = i;
  for (let d = 0; from > 0; from--) {
    const k = ks[from - 1];
    if (op(k, ")")) d++;
    else if (op(k, "(")) { if (d) d--; else if (isWord(ks[from], "SELECT", "WITH")) break; }
    else if (!d && isWord(k, "UNION", "EXCEPT", "INTERSECT")) break;
  }
  const out = [];
  let d = 0;
  for (to = from; to < ks.length; to++) {
    const k = ks[to];
    if (op(k, "(")) d++;
    else if (op(k, ")")) { if (--d < 0) break; }
    else if (!d) { if (to > i && isWord(k, "UNION", "EXCEPT", "INTERSECT")) break; out.push(to); }
  }
  return out;
}

/** The SQL with each of those of pois' shape (as above) of its shape_bin. */
export function shapesAsBin(sql) {
  if (!/shape/i.test(sql) || !/pois/i.test(sql)) return sql;
  const ks = tokens(sql);
  // (More than one statement; a table or a CTE called pois; columns joined by their names; a
  // column called by an expression's text: "line_length(shape)".)
  if (ks.some((k, i) => (op(k, ";") && i < ks.length - 1) || isWord(k, "CREATE", "NATURAL", "USING") || (k.t === "ident" && /shape.*\)/i.test(k.s)))) return sql;
  const isPois = (k) => nameOf(k) === "pois";
  if (ks.some((k, i) => isPois(k) && (op(ks[i + 1], "(") || (isWord(ks[i + 1], "AS") && (op(ks[i + 2], "(") || isWord(ks[i + 2], "NOT", "MATERIALIZED")))))) return sql;
  // Whether a name is only ever a pois': each time it's said (but before a dot) is after pois.
  const only = new Map();
  const onlyPois = (name) => {
    if (!only.has(name)) only.set(name, ks.every((k, i) => nameOf(k) !== name || op(ks[i + 1], ".") || name === "pois" || isPois(ks[i - 1]) || (isWord(ks[i - 1], "AS") && isPois(ks[i - 2]))));
    return only.get(name);
  };
  // (A shape with no name before it: its own select's from has pois.)
  const fromPois = (i) => {
    const at = selectOf(ks, i), f = at.findIndex((j) => isWord(ks[j], "FROM"));
    return f >= 0 && at.slice(f + 1).some((j) => isPois(ks[j]) && (isWord(ks[j - 1], "FROM", "JOIN") || op(ks[j - 1], ",")));
  };
  let out = "", from = 0;
  for (let i = 2; i < ks.length; i++) {
    if (nameOf(ks[i]) !== "shape") continue;
    const named = op(ks[i - 1], ".") && isName(ks[i - 2]), start = named ? i - 2 : i;
    if (!op(ks[start - 1], "(") || ks[start - 2]?.t !== "word") continue;
    const f = ks[start - 2].s.toLowerCase(), next = ks[i + 1];
    const type = f === "json_extract" && op(next, ",") && ks[i + 2]?.s === "'$.type'" && op(ks[i + 3], ")");
    // (collect(shape) in one of ONE: hull(collect(shape)), road_length(collect(shape)).)
    const collected = f === "collect" && op(next, ")") && op(ks[start - 3], "(") && ks[start - 4]?.t === "word" && ONE.includes(ks[start - 4].s.toLowerCase()) && op(ks[i + 2], ")");
    if (!type && !collected && !(ONE.includes(f) && op(next, ")")) && !(f === "intersects" && op(next, ","))) continue;
    if (!(named ? onlyPois(nameOf(ks[start])) : fromPois(i))) continue;
    const col = `${sql.slice(ks[start].at, ks[i].at)}shape_bin`;
    out += sql.slice(from, ks[start - 2].at) + (type ? `shape_type(${col})` : `${sql.slice(ks[start - 2].at, ks[start].at)}${col}`);
    from = type ? ks[i + 3].end : ks[i].end;
  }
  return out + sql.slice(from);
}

// A query as it's run: its shape functions by shape_bin (shapesAsBin), if that and the query as
// it was both compile, and its columns' names as they were (a line_length(shape) with no as).
export function asRun(db, sql) {
  const bin = shapesAsBin(sql);
  if (bin === sql) return { sql };
  const namesOf = (s) => { const st = db.prepare(s); try { return st.getColumnNames(); } finally { st.finalize(); } };
  try { const names = namesOf(sql); return namesOf(bin).length === names.length ? { sql: bin, names } : { sql }; } catch { return { sql }; }
}
