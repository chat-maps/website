// The SQL page's map colours (sql.js, #624): a result's `layer` column, each of its values
// a colour of PALETTE (in the order they're first seen) and a line of the legend; its
// `color` column, a row's own colour (any CSS colour), over its layer's. Neither: DEFAULT.

export const DEFAULT = "#2563eb";
// (The first DEFAULT: one layer looks as no layer does.)
export const PALETTE = [DEFAULT, "#16a34a", "#dc2626", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"];
// (Layers past the palette's: one grey, and said so in the legend.)
export const REST = "#6b7280";

/** Each row's colour, and the legend: { colors: [css], legend: [{ name, color }] }. A
 *  layer's colour: the first `color` one of its rows gives, else its palette's. */
export function layerColors(columns, rows) {
  const l = columns.indexOf("layer"), c = columns.indexOf("color");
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
