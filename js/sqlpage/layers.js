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
 *  layer's colour: the first `color` one of its rows gives, else its palette's. (name: the
 *  layer of a row that names none, a layer_… CTE's, ctes.js; taken: colours drawn already.) */
export function layerColors(columns, rows, { name: all = null, taken = [] } = {}) {
  const free = PALETTE.filter((p) => !taken.includes(p));
  const l = columns.indexOf("layer"), c = columns.includes("color") ? columns.indexOf("color") : columns.indexOf("colour");
  const own = (r) => (c >= 0 && r[c] != null && String(r[c]).trim() ? String(r[c]).trim() : null);
  const nameOf = (r) => (l >= 0 && r[l] != null ? String(r[l]) : all);
  const layers = new Map();
  for (const r of rows) {
    const name = nameOf(r);
    if (name == null) continue;
    if (!layers.has(name)) layers.set(name, layers.size < free.length ? free[layers.size] : REST);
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

// (What's drawn of a row, not told of it.)
const LOOKS = new Set(["layer", "color", "colour", ...Object.keys(KNOBS)]);
/** Whether a layer_… CTE's row has nothing to show in the drawer: only its shape (its column:
 *  drawn; or lon and lat) and how it looks. */
export const isBare = (columns, row, drawn) => columns.every((c, k) => k === drawn || row[k] == null || LOOKS.has(c) || (drawn < 0 && (c === "lon" || c === "lat")));

// The map draws a result's first MAP_MAX rows; past that, the status says so (sql.js).
// (232,502, the United States' restaurants: drawn within 5 s of the result, the page 0.3-0.4
// GB, #1014.)
export const MAP_MAX = 250000;
/** What the status adds for a result of n rows: null, or that the map has only some. */
export const mapCut = (n) => (n > MAP_MAX ? `map: the first ${MAP_MAX.toLocaleString("en")}` : null);
