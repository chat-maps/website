// Ski runs in their difficulty's colour (piste:difficulty), as resorts mark
// them. The colours differ by region: in Europe easy is blue, intermediate
// red; in North America (and elsewhere, by default) easy is green,
// intermediate blue. Advanced is black in both.

const EUROPE = { novice: "#16a34a", easy: "#2563eb", intermediate: "#dc2626", advanced: "#111111", expert: "#111111", freeride: "#ea580c", extreme: "#ea580c" };
const AMERICA = { novice: "#16a34a", easy: "#16a34a", intermediate: "#2563eb", advanced: "#111111", expert: "#111111", freeride: "#ea580c", extreme: "#ea580c" };

/** A run that says no difficulty: grey, not the layer's colour (red, read as intermediate). */
export const NO_DIFFICULTY_COLOR = "#78716c";

/** Every colour a ski run may be drawn in, in either region. */
export const PISTE_COLORS = [...new Set([...Object.values(EUROPE), ...Object.values(AMERICA), NO_DIFFICULTY_COLOR])];

export const DIFFICULTIES = ["novice", "easy", "intermediate", "advanced", "expert", "freeride", "extreme"];
export const LABELS = { novice: "Novice", easy: "Easy", intermediate: "Intermediate", advanced: "Advanced", expert: "Expert", freeride: "Freeride", extreme: "Extreme" };

/** Europe, roughly: from Iceland and the Canaries to the Urals. */
export const inEurope = ([lon, lat]) => lon > -25 && lon < 50 && lat > 27 && lat < 72;

/** The colours of the difficulties: Europe's, or North America's (and elsewhere's). */
export const palette = (europe) => (europe ? EUROPE : AMERICA);

/** The colour of a difficulty in the region of `lonlat`, or "". */
export function pisteColor(difficulty, lonlat) {
  return palette(lonlat && inEurope(lonlat))[difficulty] || "";
}

const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);
const segKey = (a, b) => {
  const [p, q] = [`${a[0].toFixed(7)},${a[1].toFixed(7)}`, `${b[0].toFixed(7)},${b[1].toFixed(7)}`];
  return p < q ? `${p} ${q}` : `${q} ${p}`;
};

/**
 * A run mapped twice, as its pieces (ways, each with its difficulty) and as
 * a route over them (a name, often no difficulty): the route, where the
 * pieces draw all of it, gets _hidden, and isn't drawn (its line would hide
 * theirs, in the wrong colour). It still names them (_partOf, js/map/core/joined.js).
 */
export function markCoveredRoutes(features) {
  const drawn = new Set();
  for (const f of features) {
    if (f.properties["@type"] === "relation") continue;
    for (const l of lineParts(f.geometry)) for (let i = 1; i < l.length; i++) drawn.add(segKey(l[i - 1], l[i]));
  }
  for (const f of features) {
    if (f.properties["@type"] !== "relation") continue;
    let n = 0, covered = 0;
    for (const l of lineParts(f.geometry)) for (let i = 1; i < l.length; i++) { n++; if (drawn.has(segKey(l[i - 1], l[i]))) covered++; }
    if (n && covered / n >= 0.95) f.properties._hidden = true;
  }
}

