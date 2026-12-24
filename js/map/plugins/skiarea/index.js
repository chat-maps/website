// Ski areas (landuse=winter_sports): their runs and lifts, gathered onto
// them. OpenStreetMap maps the runs (piste:type=downhill) and lifts
// (aerialway=*) as their own ways inside the ski area's outline, so a
// second query, for its contents, finds them, as js/map/plugins/inside does for
// parks. Each area: "68 runs · 107 km · 53 lifts · 1,250 m vertical" under
// its name, with a bar of its runs' colours (how hard its terrain is, at a
// glance); in its popup, its runs by colour, its lifts by kind and its
// vertical drop (from heights, once drawn); the panel sorts by any of them.

import { boxesOver } from "../../core/near.js";
import { inArea } from "../../../shared/area.js";
import { lineLength } from "../../../shared/measure.js";
import { DIFFICULTIES, inEurope, palette, NO_DIFFICULTY_COLOR } from "../pistes/runs.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

// Kinds of lift skiers ride (not stations, pylons, goods lifts or zip lines), and their names.
const LIFTS = { chair_lift: "chair lift", gondola: "gondola", cable_car: "cable car", mixed_lift: "mixed lift", drag_lift: "drag lift", "t-bar": "T-bar", "j-bar": "J-bar", platter: "platter", rope_tow: "rope tow", magic_carpet: "magic carpet" };
const RULES = [{ "piste:type": "downhill" }, { aerialway: Object.keys(LIFTS) }];

// A difficulty as the colour resorts mark it with, which differs by region (js/map/plugins/pistes/runs.js).
const COLOURS = {
  europe: { novice: "green", easy: "blue", intermediate: "red", advanced: "black", expert: "black", freeride: "freeride", extreme: "freeride" },
  elsewhere: { novice: "green", easy: "green", intermediate: "blue", advanced: "black", expert: "double black", freeride: "freeride", extreme: "freeride" },
};
const ORDER = ["green", "blue", "red", "black", "double black", "freeride", "not given"];
export const colourOf = (difficulty, europe) => (DIFFICULTIES.includes(difficulty) ? COLOURS[europe ? "europe" : "elsewhere"][difficulty] : "not given");
// A colour's paint, as the pistes plugin draws runs.
const paintOf = (colour, europe) => {
  if (colour === "not given") return NO_DIFFICULTY_COLOR;
  // Drawn black like black, on the map; in a bar, striped, to tell them apart.
  if (colour === "double black") return "repeating-linear-gradient(135deg, #111 0 3px, #9ca3af 3px 4px)";
  const d = DIFFICULTIES.find((x) => colourOf(x, europe) === colour);
  return palette(europe)[d];
};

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
    const c = { metres: {}, runs: {}, lifts: {}, ends: [], europe };
    const inside = (p) => inArea(p, outline);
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
      // Its ends, for the vertical drop: the tops and bottoms of runs.
      for (const line of lineParts(f.geometry)) for (const e of [line[0], line.at(-1)]) if (inside(e)) c.ends.push(e);
      // A run in pieces shares its name: once (by colour: two runs may share a name).
      const name = p.name ?? p["piste:name"];
      if (name && !named.has(`${name}\u0000${colour}`)) { named.add(`${name}\u0000${colour}`); c.runs[colour] = (c.runs[colour] || 0) + 1; }
    }
    for (const f of lifts) {
      const line = lineParts(f.geometry)[0];
      const mid = line[Math.floor(line.length / 2)];
      if (inArea(mid, outline)) {
        const k = LIFTS[f.properties.aerialway];
        c.lifts[k] = (c.lifts[k] || 0) + 1;
        c.ends.push(line[0], line.at(-1)); // its stations: the tops of most runs
      }
    }
    out.set(a, c);
  }
  return out;
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const byColour = (o) => Object.keys(o).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

// (Not a sliver of a run just inside the edge: under 100 m, of no named run.)
const colours = (c) => byColour(c.metres).filter((col) => c.runs[col] || c.metres[col] >= 100);

/** Its runs' colours for a bar, easiest first: [{ label, color, n (metres) }]. */
export const mixOf = (c) => colours(c).map((col) => ({ label: col, color: paintOf(col, c.europe), n: c.metres[col] }));

/** A bar of a mix (mixOf), as HTML: each colour as wide as its share of the runs' length. */
export function mixBar(mix) {
  if (!mix?.length) return "";
  const total = mix.reduce((a, b) => a + b.n, 0);
  return `<span class="mix">${mix.map((m) => `<span style="flex:${Math.round(m.n)};background:${m.color}" title="${m.label}: ${Math.round((100 * m.n) / total)}% of the runs' length"></span>`).join("")}</span>`;
}

// The mix on a feature, as fetched or as drawn (where the map makes lists text).
const mixIn = (p) => { const v = p["_skiarea.mix"]; try { return typeof v === "string" ? JSON.parse(v) : v || []; } catch { return []; } };

/** Its runs in words: "8 green (6.1 km) · 21 blue (32 km) · 14 red · …", by colour, named runs counted. */
export function runsText(c) {
  return colours(c).map((col) => `${c.runs[col] ? `${c.runs[col]} ` : ""}${col} (${km(c.metres[col])})`).join(" · ");
}
/** Its lifts in words: "12 chair lifts · 3 gondolas · 20 drag lifts", most first. */
export function liftsText(c) {
  return Object.entries(c.lifts).sort((a, b) => b[1] - a[1]).map(([k, n]) => plural(n, k)).join(" · ");
}
/** The line under its name: "68 runs · 107 km · 53 lifts", and its vertical drop once known ("· 1,250 m vertical"). */
export function summaryText(c, vertical) {
  return [sum(c.runs) && plural(sum(c.runs), "run"), sum(c.metres) && km(sum(c.metres)), sum(c.lifts) && plural(sum(c.lifts), "lift"), vertical && `${Math.round(vertical).toLocaleString("en")} m vertical`].filter(Boolean).join(" · ");
}

// At most this many of its runs' and lifts' ends have their heights looked up, spread over them.
const MOST_ENDS = 300;
/** The highest and lowest of an area's ends ([lng, lat]), from heightAt: { low, high } or null. */
export async function heightsOf(ends, heightAt) {
  const picked = ends.length <= MOST_ENDS ? ends : Array.from({ length: MOST_ENDS }, (_, i) => ends[Math.floor((i * ends.length) / MOST_ENDS)]);
  // Zoom 12: a few tiles for a whole ski area; near enough for its top and bottom.
  const hs = (await Promise.all(picked.map((p) => heightAt(p, 12).catch(() => null)))).filter(Number.isFinite);
  return hs.length >= 2 ? { low: Math.min(...hs), high: Math.max(...hs) } : null;
}
const m = (v) => `${Math.round(v).toLocaleString("en")} m`;

// The box around the areas, no bigger than the layer's box with a margin.
// Each area's own box (not one round them all: Utah's ski areas', all of Utah, #288),
// kept to a little past the layer's box.
export function searchBox(areas, bbox) {
  const mx = (bbox[2] - bbox[0]) * 0.25, my = (bbox[3] - bbox[1]) * 0.25;
  const boxes = areas.map((a) => {
    let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of (a.geometry.type === "Polygon" ? a.geometry.coordinates : a.geometry.coordinates.flat()).flat()) {
      w = Math.min(w, p[0]); s = Math.min(s, p[1]); e = Math.max(e, p[0]); n = Math.max(n, p[1]);
    }
    return [Math.max(w, bbox[0] - mx), Math.max(s, bbox[1] - my), Math.min(e, bbox[2] + mx), Math.min(n, bbox[3] + my)];
  }).filter((b) => b[0] <= b[2] && b[1] <= b[3]);
  return boxes.length ? boxesOver(boxes) : [];
}

const WHY = "the runs (piste:type=downhill) and lifts (aerialway) OpenStreetMap has inside its outline";

export default {
  id: "skiarea",
  name: "Ski area runs and lifts",
  busy: "finding each ski area's runs and lifts",
  appliesTo: (layer) => !layer.source && layer.tags?.landuse === "winter_sports",
  fields: {
    summary: { label: "has", why: WHY, popup: false, fact: true, replacesSize: true }, // its hectares go after it
    // Its runs' colours, as a bar under its name and in its popup.
    mix: { label: "runs by colour", why: `${WHY}: each colour as long as its runs`, popup: false, bar: true },
    runs: { label: "runs", why: `${WHY}: by colour, as resorts mark them; named runs counted (a run in pieces once), all measured`, popup: "top",
      format: (v, p) => `${mixBar(mixIn(p))}${v}` },
    lifts: { label: "lifts", why: `${WHY}: lifts people ride, not goods lifts`, popup: "top", format: (v) => v },
    drop: { label: "vertical", why: "from the highest to the lowest of its lifts' stations and its runs' ends, by the heights of the ground (Mapterhorn)", popup: "top", format: (v) => v },
    nruns: { label: "runs", why: `${WHY}: named runs, a run in pieces once`, popup: false, type: "number", sort: "most runs", format: (v) => plural(v, "run") },
    km: { label: "km of runs", why: `${WHY}: the runs' length inside it`, popup: false, type: "number", sort: "most km of runs", format: (v) => km(v * 1000) },
    count: { label: "lifts", why: WHY, popup: false, type: "number", sort: "most lifts", format: (v) => plural(v, "lift") },
    vertical: { label: "vertical", why: "its vertical drop", popup: false, type: "number", sort: "most vertical", format: (v) => m(v) },
  },
  async enrich(features, { bbox, osm, set, heightAt }) {
    const areas = features.filter((f) => isArea(f.geometry));
    if (!areas.length || !osm) return;
    const boxes = searchBox(areas, bbox);
    const found = boxes.length ? await osm(boxes, RULES) : [];
    const withEnds = [];
    for (const [a, c] of contentsOf(areas, found)) {
      const any = sum(c.metres) || sum(c.lifts);
      set(a, "summary", any ? summaryText(c) : undefined);
      set(a, "mix", sum(c.metres) ? mixOf(c) : undefined);
      set(a, "runs", sum(c.metres) ? runsText(c) : undefined);
      set(a, "lifts", sum(c.lifts) ? liftsText(c) : undefined);
      set(a, "nruns", any ? sum(c.runs) : undefined);
      set(a, "km", any ? sum(c.metres) / 1000 : undefined);
      set(a, "count", any ? sum(c.lifts) : undefined);
      if (c.ends.length >= 2) withEnds.push([a, c]);
    }
    const stats = { skiarea: found.length };
    if (!heightAt || !withEnds.length) return { stats };
    // Once drawn: its vertical drop, from the heights of its ends.
    const later = Promise.all(withEnds.map(async ([a, c]) => {
      const h = await heightsOf(c.ends, heightAt);
      return h ? [ref(a), { vertical: h.high - h.low, drop: `${m(h.high - h.low)}, from ${m(h.low)} to ${m(h.high)}`, summary: summaryText(c, h.high - h.low) }] : null;
    })).then((pairs) => new Map(pairs.filter(Boolean)));
    return { stats, later };
  },
};
