// Ski runs in their difficulty's colour (piste:difficulty), as resorts mark
// them. The colours differ by region: in Europe easy is blue, intermediate
// red; in North America (and elsewhere, by default) easy is green,
// intermediate blue. Advanced is black in both.

const EUROPE = { novice: "#16a34a", easy: "#2563eb", intermediate: "#dc2626", advanced: "#111111", expert: "#111111", freeride: "#ea580c", extreme: "#ea580c" };
const AMERICA = { novice: "#16a34a", easy: "#16a34a", intermediate: "#2563eb", advanced: "#111111", expert: "#111111", freeride: "#ea580c", extreme: "#ea580c" };

/** Every colour a ski run may be drawn in, in either region. */
export const PISTE_COLORS = [...new Set([...Object.values(EUROPE), ...Object.values(AMERICA)])];

export const DIFFICULTIES = ["novice", "easy", "intermediate", "advanced", "expert", "freeride", "extreme"];
const LABELS = { novice: "Novice", easy: "Easy", intermediate: "Intermediate", advanced: "Advanced", expert: "Expert", freeride: "Freeride", extreme: "Extreme" };

/** Europe, roughly: from Iceland and the Canaries to the Urals. */
export const inEurope = ([lon, lat]) => lon > -25 && lon < 50 && lat > 27 && lat < 72;

/** The colour of a difficulty in the region of `lonlat`, or "". */
export function pisteColor(difficulty, lonlat) {
  return ((lonlat && inEurope(lonlat)) ? EUROPE : AMERICA)[difficulty] || "";
}

/** Ski runs and lifts take their own colours, like routes: the layer's tags say so. */
export const ownColoured = (tags) => tags?.type === "route" || tags?.["piste:type"] !== undefined;

/**
 * Adds _colour, its difficulty's colour, to each run that has one, for the
 * area of `bbox` [w, s, e, n].
 */
export function annotatePistes(features, bbox) {
  const centre = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
  for (const f of features) {
    const c = pisteColor(f.properties["piste:difficulty"], centre);
    if (c) f.properties._colour = c;
  }
}

/** The difficulties a layer's runs have, easiest first, for its legend: [{ label, color }]. */
export function difficultiesIn(fc) {
  const seen = new Map();
  for (const f of fc?.features || []) {
    const d = f.properties["piste:difficulty"];
    if (f.properties._colour && LABELS[d] && !seen.has(d)) seen.set(d, f.properties._colour);
  }
  return DIFFICULTIES.filter((d) => seen.has(d)).map((d) => ({ label: LABELS[d], color: seen.get(d) }));
}
