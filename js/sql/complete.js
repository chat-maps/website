// The SQL page's autocomplete (#500): what to offer where the cursor is. A word (a table,
// a column, a function, a keyword) as it's typed; a place inside within(geom, '…'),
// intersects(shape, '…'), outline('…') and osm_id('…'), from the map's place search, the
// same that within() resolves a name with (reader.js placeCalled). sql.js shows them.
import { tokens } from "./sqltokens.js";

// The tables, their columns and the functions, as tables.js has them (test/sqlcomplete
// checks they're the same), and SQL's words a query here uses most.
export const TABLES = ["pois", "names", "addresses", "crossings", "junctions", "nearest"];
export const COLUMNS = {
  pois: ["name", "osm", "tags", "popularity", "size_m2", "lon", "lat", "geom", "shape", "members", "parents", "junctions"],
  names: ["name", "alias", "alias_key", "osm", "kind", "addr", "town", "region", "country", "popularity", "size_m2", "lon", "lat", "geom"],
  addresses: ["number", "street", "city", "osm", "osm_all", "town", "region", "country", "lon", "lat", "geom"],
  crossings: ["a", "b", "town", "region", "country", "lon", "lat", "geom"],
  junctions: ["node", "lon", "lat", "geom", "way", "name", "tags", "is_end", "forward", "bearing"],
};
export const FUNCTIONS = ["within", "has_tag", "tag_is", "intersects", "outline", "osm_id", "osm_summary", "around", "dwithin", "distance", "area", "centroid", "hull", "road_length", "line_length", "collect"];
const KEYWORDS = ["select", "from", "where", "and", "or", "not", "null", "is", "in", "like", "between", "order", "by", "group", "having", "limit", "offset", "desc", "asc", "as", "distinct", "count", "sum", "avg", "min", "max", "join", "left", "on", "with", "case", "when", "then", "else", "end", "union", "exists", "json_extract", "coalesce", "round", "length", "lower", "upper"];

// The functions whose argument is a place, and which argument (from 0).
const PLACE_ARG = { within: 1, intersects: 1, outline: 0, osm_id: 0 };

/** What to complete at pos: { kind: "place", prefix, from, to, closed } (inside a place's
 *  quotes: from, to the string's whole token), { kind: "word", prefix, from, to }, or null. */
export function contextAt(sql, pos) {
  const ts = tokens(sql);
  const i = ts.findIndex((t) => t.at < pos && pos <= t.end);
  if (i < 0) return null;
  const t = ts[i];
  if (t.t === "str") {
    const closed = t.end - t.at >= 2 && sql[t.end - 1] === "'" && !(t.end === sql.length && unclosed(t.s));
    if (closed && pos === t.end) return null; // (after its closing quote)
    const arg = argOf(ts, i);
    if (!arg || PLACE_ARG[arg.fn] !== arg.n) return null;
    return { kind: "place", prefix: sql.slice(t.at + 1, pos).replaceAll("''", "'"), from: t.at, to: closed ? t.end : pos, closed };
  }
  if (t.t === "word" && pos === t.end && ts[i - 1]?.s !== ".") return { kind: "word", prefix: t.s, from: t.at, to: t.end };
  return null;
}

// Whether a string token runs to the end without its closing quote ('abc, 'it''s).
function unclosed(s) {
  let n = 0;
  for (let k = 1; k < s.length; k++) if (s[k] === "'") n++;
  return n % 2 === 0;
}

// The function call a token is an argument of, and which: { fn, n }, or null.
function argOf(ts, i) {
  let depth = 0, n = 0;
  for (let k = i - 1; k >= 0; k--) {
    const s = ts[k].s;
    if (ts[k].t !== "op") continue;
    if (s === ")") depth++;
    else if (s === "(") {
      if (depth === 0) { const w = ts[k - 1]; return w?.t === "word" ? { fn: w.s.toLowerCase(), n } : null; }
      depth--;
    } else if (s === "," && depth === 0) n++;
  }
  return null;
}

/** The words that start with prefix (any case), best first: the query's tables' columns,
 *  then functions, tables, other columns and keywords. Not the word itself, typed whole. */
export function wordsFor(prefix, sql = "", limit = 8) {
  const p = prefix.toLowerCase();
  if (!p) return [];
  const named = new Set(tokens(sql).filter((t) => t.t === "word").map((t) => t.s.toLowerCase()));
  const own = TABLES.filter((t) => named.has(t)).flatMap((t) => COLUMNS[t] || []);
  const all = [...own, ...FUNCTIONS, ...TABLES, ...Object.values(COLUMNS).flat(), ...KEYWORDS];
  const out = [];
  for (const w of all) if (w.startsWith(p) && w !== p && !out.includes(w)) out.push(w);
  return out.slice(0, limit);
}

/** A place's text that within() finds it by: its name, else with its region, else with its
 *  whole context, else its OSM id. (search: searchPlaces; its first is what within() takes.) */
export async function placeText(place, search, cutShort = () => false) {
  const ctx = place.context ? place.context.split(", ") : [];
  const tries = [place.name, ...(ctx.length ? [`${place.name}, ${ctx[0]}`] : []), ...(ctx.length > 1 ? [`${place.name}, ${place.context}`] : [])];
  for (const text of tries) {
    const [first] = await search(text, { limit: 1 }).catch(() => []);
    if (first?.osm === place.osm && !cutShort(text, first)) return text;
  }
  return place.osm;
}

/** The SQL with a choice put in: { sql, pos } (the cursor after it). A place: quoted, its
 *  ' doubled, the closing quote added if it had none. */
export function insert(sql, ctx, text) {
  const put = ctx.kind === "place" ? `'${text.replaceAll("'", "''")}'` : text;
  const next = sql.slice(0, ctx.from) + put + sql.slice(ctx.to);
  return { sql: next, pos: ctx.from + put.length };
}
