// The SQL page's map colours (sql.js, #624): a result's `layer` column, each of its values
// a colour of PALETTE (in the order they're first seen) and a line of the legend; its
// `color` (or `colour`) column, a row's own colour (any CSS colour), over its layer's.
// Neither: DEFAULT.
// And a row's own `opacity` (0 to 1: an area's fill, a line, a point), `size` (pixels: a
// point's radius, a line's or an outline's width) and `label` (text by it on the map).

export const DEFAULT = "#2563eb";
// (The first DEFAULT: one layer looks as no layer does.)
export const PALETTE = [DEFAULT, "#16a34a", "#dc2626", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"];
// (Layers past the palette's: one grey, and said so in the legend.)
export const REST = "#6b7280";

/** Each row's colour, and the legend: { colors: [css], legend: [{ name, color }] }. A
 *  layer's colour: the first `color` one of its rows gives, else its palette's. */
export function layerColors(columns, rows) {
  const l = columns.indexOf("layer"), c = columns.includes("color") ? columns.indexOf("color") : columns.indexOf("colour");
  const own = (r) => (c >= 0 && r[c] != null && String(r[c]).trim() ? String(r[c]).trim() : null);
  const nameOf = (r) => (l >= 0 && r[l] != null ? String(r[l]) : null);
  const layers = new Map();
  for (const r of rows) {
    const name = nameOf(r);
    if (name == null) continue;
    if (!layers.has(name)) layers.set(name, layers.size < PALETTE.length ? PALETTE[layers.size] : REST);
  }
  const given = new Map();
  for (const r of rows) { const name = nameOf(r); if (name != null && !given.has(name) && own(r)) given.set(name, own(r)); }
  for (const [name, color] of given) layers.set(name, color);
  const colors = rows.map((r) => own(r) || (nameOf(r) != null ? layers.get(nameOf(r)) : DEFAULT));
  return { colors, legend: [...layers].map(([name, color]) => ({ name, color })) };
}

// (opacity's and size's bounds: a number outside them is the nearest; not a number, none.)
export const KNOBS = { opacity: [0, 1], size: [0, 40] };

/** Each row's opacity, size and label: { opacity: [n|null], size: [n|null], label: [s|null] }
 *  (null: none, the map's default). */
export function rowKnobs(columns, rows) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(KNOBS)) {
    const c = columns.indexOf(k);
    out[k] = rows.map((r) => { const v = c >= 0 && r[c] != null && r[c] !== "" ? Number(r[c]) : NaN; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; });
  }
  const l = columns.indexOf("label");
  out.label = rows.map((r) => (l >= 0 && r[l] != null && String(r[l]).trim() ? String(r[l]) : null));
  return out;
}

// The names the page gives a meaning to, that are OSM keys too or could be: a bridge's
// `layer` isn't a layer of the map. (`colour` is left out: a tag's colour is one to draw.)
const MEANT = new Set(["layer", "color", "opacity", "size", "label", "lon", "lat", "geom", "shape"]);

/** A result's columns as the page shows them: a tag with no alias, `tags ->> 'cuisine'` or
 *  `r.tags ->> 'cuisine'`, by its key, cuisine. As it was where the key is a name the page
 *  gives a meaning to (MEANT), or another column's. */
export function shownNames(columns) {
  const names = columns.map((c) => /^(?:\w+\s*\.\s*)?tags\s*->>\s*'([^'$][^']*)'$/i.exec(c.trim())?.[1] ?? c);
  return names.map((n, i) => (n !== columns[i] && (MEANT.has(n) || names.indexOf(n) !== names.lastIndexOf(n)) ? columns[i] : n));
}

// The map draws a result's first MAP_MAX rows; past that, the status says so (sql.js).
export const MAP_MAX = 20000;
/** What the status adds for a result of n rows: null, or that the map has only some. */
export const mapCut = (n) => (n > MAP_MAX ? `map: the first ${MAP_MAX.toLocaleString("en")}` : null);
