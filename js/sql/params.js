// The SQL page's named parameters (sql.js): :place in a query, each a box under it, its
// value bound when the query runs (a link keeps the values). SQLite's @place and $place
// aren't taken: a query with one is turned away (strayParamsOf), not run with it NULL.

/** A query's parameters' names, as written (":place"), in order, each once: not in a
 *  string, a quoted name or a comment. */
export const paramsOf = (sql) => namesOf(sql).filter((n) => n[0] === ":");

/** Its @place and $place names: not taken. */
export const strayParamsOf = (sql) => namesOf(sql).filter((n) => n[0] !== ":");

function namesOf(sql) {
  const out = [];
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const end = ch === "[" ? "]" : ch;
      for (i++; i < sql.length && sql[i] !== end; i++);
    } else if (ch === "-" && sql[i + 1] === "-") {
      for (; i < sql.length && sql[i] !== "\n"; i++);
    } else if (ch === "/" && sql[i + 1] === "*") {
      const j = sql.indexOf("*/", i + 2);
      i = j < 0 ? sql.length : j + 1;
    } else if ((ch === ":" || ch === "@" || ch === "$") && /[A-Za-z_]/.test(sql[i + 1] || "") && !(ch === ":" && sql[i - 1] === ":")) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i + 1));
      const name = ch + m[0];
      if (!out.includes(name)) out.push(name);
      i += m[0].length;
    }
  }
  return out;
}

/** A box's text as a value to bind: a number if it reads as one, NULL if empty, else text. */
export function valueOf(text) {
  const t = String(text ?? "");
  if (t === "") return null;
  return /^-?(\d+\.?\d*|\.\d+)$/.test(t.trim()) ? Number(t) : t;
}

// :viewport (#717): not typed, but the map's view when the query runs, as a box
// [west, south, east, north] bound as a GeoJSON polygon, for within(geom, :viewport).

/** Whether a parameter's name (":viewport") is the map's view. */
export const isViewport = (name) => name === ":viewport";

/** A view's bounds as a box to bind: on the planet (a view of more than one world, all of
 *  it), to 5 decimals (about a metre). */
export function viewportBox([w, s, e, n]) {
  const r = (v) => Math.round(v * 1e5) / 1e5;
  const lat = (v) => r(Math.max(-85.05113, Math.min(85.05113, v)));
  if (e - w >= 360) [w, e] = [-180, 180];
  return [r(Math.max(-180, w)), lat(s), r(Math.min(180, e)), lat(n)];
}

/** A box as a link has it ("w,s,e,n"), and back: null if it isn't one. */
export const viewportText = (box) => box.join(",");
export function viewportOf(text) {
  const box = String(text ?? "").split(",").map(Number);
  return box.length === 4 && box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3] ? box : null;
}

/** A box as the value bound: a GeoJSON polygon, as within() takes a shape. */
export function viewportShape([w, s, e, n]) {
  return JSON.stringify({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
}

// A link's hash from its [name, value] pairs: as URLSearchParams has it, but with nothing in
// it that Markdown reads as its own, so a link pasted in a chat or an issue stays whole: a
// space as %20 (not +), and * ( ) _ ~ ! ' as %-codes (a pair of *s italicises the link
// and cuts it short there; a ")" ends a Markdown link). (Both decode the same.)
export const linkHashOf = (pairs) => "#" + new URLSearchParams(pairs).toString()
  .replace(/\+/g, "%20").replace(/[*()_~!']/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
