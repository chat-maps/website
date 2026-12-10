// Ski areas (landuse=winter_sports): their runs and lifts, gathered onto
// them. OpenStreetMap maps the runs (piste:type=downhill) and lifts
// (aerialway=*) as their own ways inside the ski area's outline, so a
// second query, for its contents, finds them, as js/plugins/inside does for
// parks. Each area: "142 km of runs · 63 lifts" under its name; in its
// popup, its runs by colour and its lifts by kind; the panel sorts by
// either. Issue #6 follow-up.

import { inArea } from "../../core/area.js";
import { lineLength } from "../../core/measure.js";
import { DIFFICULTIES, inEurope } from "../pistes/runs.js";

// Kinds of lift skiers ride (not stations, pylons, goods lifts or zip lines), and their names.
const LIFTS = { chair_lift: "chair lift", gondola: "gondola", cable_car: "cable car", mixed_lift: "mixed lift", drag_lift: "drag lift", "t-bar": "T-bar", "j-bar": "J-bar", platter: "platter", rope_tow: "rope tow", magic_carpet: "magic carpet" };
const RULES = [{ "piste:type": "downhill" }, { aerialway: Object.keys(LIFTS) }];

// A difficulty as the colour resorts mark it with, which differs by region (js/plugins/pistes/runs.js).
const COLOURS = {
  europe: { novice: "green", easy: "blue", intermediate: "red", advanced: "black", expert: "black", freeride: "freeride", extreme: "freeride" },
  elsewhere: { novice: "green", easy: "green", intermediate: "blue", advanced: "black", expert: "double black", freeride: "freeride", extreme: "freeride" },
};
const ORDER = ["green", "blue", "red", "black", "double black", "freeride", "not given"];
export const colourOf = (difficulty, europe) => (DIFFICULTIES.includes(difficulty) ? COLOURS[europe ? "europe" : "elsewhere"][difficulty] : "not given");

const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const plural = (n, word) => `${n.toLocaleString("en")} ${n === 1 ? word : word.endsWith("s") ? word : `${word}s`}`;
const km = (m) => `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;

/**
 * What's in each ski area, from the runs and lifts found: Map of area ->
 * { metres: { colour: m }, runs: { colour: n } (named runs: their pieces
 * once), lifts: { kind: n } }. A run counts for the stretches of it inside
 * the outline (the middle of each stretch); a lift, if its middle is inside.
 */
export function contentsOf(areas, found) {
  // Runs: their pieces (ways), not the routes over them, which would count them twice.
  const runs = found.filter((f) => f.properties["piste:type"] === "downhill" && f.properties["@type"] !== "relation" && lineParts(f.geometry).length);
  const lifts = found.filter((f) => LIFTS[f.properties.aerialway] && lineParts(f.geometry).length);
  const out = new Map();
  for (const a of areas) {
    if (!isArea(a.geometry)) continue;
    const outline = [a.geometry];
    const europe = inEurope((a.geometry.type === "Polygon" ? a.geometry.coordinates[0] : a.geometry.coordinates[0][0])[0]);
    const c = { metres: {}, runs: {}, lifts: {} };
    const named = new Set();
    for (const f of runs) {
      const p = f.properties;
      const colour = colourOf(p["piste:difficulty"], europe);
      let m = 0;
      for (const line of lineParts(f.geometry)) for (let i = 1; i < line.length; i++) {
        const mid = [(line[i - 1][0] + line[i][0]) / 2, (line[i - 1][1] + line[i][1]) / 2];
        if (inArea(mid, outline)) m += lineLength([line[i - 1], line[i]]);
      }
      if (!m) continue;
      c.metres[colour] = (c.metres[colour] || 0) + m;
      // A run in pieces shares its name: once (by colour: two runs may share a name).
      const name = p.name ?? p["piste:name"];
      if (name && !named.has(`${name}\u0000${colour}`)) { named.add(`${name}\u0000${colour}`); c.runs[colour] = (c.runs[colour] || 0) + 1; }
    }
    for (const f of lifts) {
      const line = lineParts(f.geometry)[0];
      const mid = line[Math.floor(line.length / 2)];
      if (inArea(mid, outline)) { const k = LIFTS[f.properties.aerialway]; c.lifts[k] = (c.lifts[k] || 0) + 1; }
    }
    out.set(a, c);
  }
  return out;
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const byColour = (o) => Object.keys(o).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

/** Its runs in words: "8 green (6.1 km) · 21 blue (32 km) · 14 red · …", by colour, named runs counted. */
export function runsText(c) {
  // (Not a sliver of a run just inside the edge: under 100 m, of no named run.)
  return byColour(c.metres).filter((col) => c.runs[col] || c.metres[col] >= 100).map((col) => `${c.runs[col] ? `${c.runs[col]} ` : ""}${col} (${km(c.metres[col])})`).join(" · ");
}
/** Its lifts in words: "12 chair lifts · 3 gondolas · 20 drag lifts", most first. */
export function liftsText(c) {
  return Object.entries(c.lifts).sort((a, b) => b[1] - a[1]).map(([k, n]) => plural(n, k)).join(" · ");
}
/** The line under its name: "142 km of runs · 63 lifts". */
export function summaryText(c) {
  return [sum(c.metres) && `${km(sum(c.metres))} of runs`, sum(c.lifts) && plural(sum(c.lifts), "lift")].filter(Boolean).join(" · ");
}

// The box around the areas, no bigger than the layer's box with a margin.
function searchBox(areas, bbox) {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const a of areas) for (const p of (a.geometry.type === "Polygon" ? a.geometry.coordinates : a.geometry.coordinates.flat()).flat()) {
    w = Math.min(w, p[0]); s = Math.min(s, p[1]); e = Math.max(e, p[0]); n = Math.max(n, p[1]);
  }
  const mx = (bbox[2] - bbox[0]) * 0.25, my = (bbox[3] - bbox[1]) * 0.25;
  return [Math.max(w, bbox[0] - mx), Math.max(s, bbox[1] - my), Math.min(e, bbox[2] + mx), Math.min(n, bbox[3] + my)];
}

const WHY = "the runs (piste:type=downhill) and lifts (aerialway) OpenStreetMap has inside its outline";

export default {
  id: "skiarea",
  name: "Ski area runs and lifts",
  appliesTo: (layer) => !layer.source && layer.tags?.landuse === "winter_sports",
  fields: {
    summary: { label: "has", why: WHY, popup: false, fact: true },
    runs: { label: "runs", why: `${WHY}: by colour, as resorts mark them; named runs counted (a run in pieces once), all measured`, popup: "top", format: (v) => v },
    lifts: { label: "lifts", why: `${WHY}: lifts people ride, not goods lifts`, popup: "top", format: (v) => v },
    km: { label: "km of runs", why: `${WHY}: the runs' length inside it`, popup: false, type: "number", sort: "most km of runs", format: (v) => km(v * 1000) },
    count: { label: "lifts", why: WHY, popup: false, type: "number", sort: "most lifts", format: (v) => plural(v, "lift") },
  },
  async enrich(features, { bbox, osm, set }) {
    const areas = features.filter((f) => isArea(f.geometry));
    if (!areas.length || !osm) return;
    const found = await osm(searchBox(areas, bbox), RULES);
    for (const [a, c] of contentsOf(areas, found)) {
      const any = sum(c.metres) || sum(c.lifts);
      set(a, "summary", any ? summaryText(c) : undefined);
      set(a, "runs", sum(c.metres) ? runsText(c) : undefined);
      set(a, "lifts", sum(c.lifts) ? liftsText(c) : undefined);
      set(a, "km", any ? sum(c.metres) / 1000 : undefined);
      set(a, "count", any ? sum(c.lifts) : undefined);
    }
    return { stats: { skiarea: found.length } };
  },
};
