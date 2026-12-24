// Ski runs by difficulty (piste:difficulty), in the colours resorts mark
// them with, which differ by region (js/map/plugins/pistes/runs.js). A run mapped twice, as
// its pieces and as a route over them, has the route hidden where the
// pieces draw it.

//
// And the ski area each run is in (#386), to tell a resort's runs from
// backcountry ones: "Ski runs in British Columbia" finds ~7,600.

import { DIFFICULTIES, LABELS, palette, inEurope, NO_DIFFICULTY_COLOR, PISTE_COLORS, markCoveredRoutes } from "./runs.js";
import { SKI_AREAS } from "../skiareas.js";
import { esc, humanize } from "../../core/featureinfo.js";
import { boxesAround } from "../../core/near.js";
import { inArea } from "../../../shared/area.js";
import { boxOf, areaOf } from "../../core/adjoin.js";
import { pointFor } from "../inside/index.js";

const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * A run's middle: a line's longest piece's middle point (by vertices); a
 * run mapped as an area, its middle; as a point, the point. Null for none.
 */
export function middleOf(g) {
  if (g?.type === "GeometryCollection") return g.geometries.map(middleOf).find(Boolean) || null;
  const parts = lineParts(g).filter((p) => p.length);
  if (!parts.length) return pointFor(g);
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a));
  return longest[Math.floor((longest.length - 1) / 2)];
}

/** Off-piste by its own tags: not groomed or patrolled, or freeride or extreme. */
export const isBackcountry = (p) => p["piste:grooming"] === "backcountry" || p["piste:difficulty"] === "freeride" || p["piste:difficulty"] === "extreme";

// Metres round each run's middle looked in for the ski area it's in.
const AREA_MARGIN = 300;

/**
 * The ski area each run's middle is in: Map of run -> its name ("" if it has
 * none), the smallest where they nest. `areas`: ski areas as areas
 * (js/map/plugins/skiareas.js skiAreaShapes).
 */
export function skiAreasOf(runs, areas) {
  const as = areas.filter((a) => isArea(a.geometry)).map((a) => ({ name: text(a.properties.name) || "", g: [a.geometry], box: boxOf(a.geometry), size: areaOf(a.geometry) })).sort((a, b) => a.size - b.size);
  const out = new Map();
  for (const r of runs) {
    const pt = middleOf(r.geometry);
    if (!pt) continue;
    const [x, y] = pt;
    const a = as.find((a) => a.box[0] <= x && x <= a.box[2] && a.box[1] <= y && y <= a.box[3] && inArea(pt, a.g));
    if (a) out.set(r, a.name);
  }
  return out;
}

const centre = (b) => (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null);

export default {
  id: "pistes",
  name: "Ski run difficulty",
  appliesTo: (layer) => layer.tags?.["piste:type"] !== undefined,
  slope: "down",
  places: SKI_AREAS,
  // Runs may only have a piste name; one down a road goes by the run's name.
  nameOf: (p) => p.name ?? p["piste:name"],
  // Two runs may share a name: pieces join only with the same difficulty.
  joinBy: (p) => p["piste:difficulty"],
  fields: {
    difficulty: {
      label: "difficulty",
      why: "piste:difficulty",
      popup: "top", // (OSM's own value, whatever it is)
      format: (v, p) => p["piste:difficulty"] && esc(humanize(p["piste:difficulty"])),
      classes: ({ bbox } = {}) => {
        const c = palette(bbox && inEurope(centre(bbox)));
        return [...DIFFICULTIES.map((d) => ({ value: d, label: LABELS[d], color: c[d] })), { value: "none", label: "Not given", color: NO_DIFFICULTY_COLOR }];
      },
      missing: "none",
      colorBy: "difficulty colours",
      colorByWhy: "draw each run in its difficulty's colour, as resorts mark them (blue/red/black in Europe, green/blue/black elsewhere)",
      colors: PISTE_COLORS,
      counts: "majority",
      ownColourWins: true,
    },
    inArea: {
      label: "ski area", why: "whether its middle is in a ski area: landuse=winter_sports, a ski hill's grounds (sport=skiing), or a site=piste relation of runs and lifts",
      popup: false, selfNamed: true,
      classes: [
        { value: "yes", label: "in a ski area", color: "#2563eb", words: ["in ski areas", "at a ski area", "at ski areas", "at a resort", "at resorts"] },
        { value: "no", label: "not in a ski area", color: "#d97706", words: ["not in ski areas", "outside ski areas", "outside a ski area"] },
      ],
      missing: "no",
      breakdown: true,
      breakdownWhy: "by its middle: a run in a ski area that's mapped only as a point counts as not in one",
      colorBy: "colour by in a ski area",
      colorByWhy: "runs in a ski area blue, others orange",
    },
    // Off-piste, by the run's own tags: not groomed or patrolled (piste:grooming=backcountry),
    // or freeride or extreme. A cat- or heli-skiing operation's runs are (#386).
    backcountry: {
      label: "backcountry", why: "piste:grooming=backcountry, or piste:difficulty freeride or extreme: off-piste",
      popup: false, selfNamed: true,
      classes: [
        { value: "yes", label: "backcountry or freeride", color: "#d97706", words: ["backcountry", "off piste", "off-piste", "freeride"] },
        { value: "no", label: "on piste", color: "#2563eb", words: ["on piste", "groomed or patrolled"] },
      ],
      missing: "no",
      breakdown: true,
      breakdownWhy: "from each run's own tags: piste:grooming=backcountry, or piste:difficulty freeride or extreme",
      colorBy: "colour by backcountry",
      colorByWhy: "backcountry and freeride runs orange, others blue",
    },
    area: { label: "ski area", why: "the ski area its middle is in", popup: "top", filter: false, format: (v) => esc(v) },
    grooming: { label: "grooming", why: "piste:grooming", popup: "top", value: (p) => p["piste:grooming"],
      format: (g) => esc({ classic: "groomed", mogul: "moguls", backcountry: "not groomed" }[g] || humanize(g)) },
  },
  defaultStyle: { colorBy: "pistes.difficulty" },
  busy: "finding each run's ski area",
  async enrich(features, { set, osm, outlineOf }) {
    for (const f of features) {
      const d = f.properties["piste:difficulty"];
      set(f, "difficulty", DIFFICULTIES.includes(d) ? d : "none");
      set(f, "backcountry", isBackcountry(f.properties) ? "yes" : "no");
    }
    markCoveredRoutes(features);
    // Looked for only round each run, not in a box round them all (issue #277).
    const runs = features.filter((f) => middleOf(f.geometry));
    if (!osm || !runs.length) return;
    const found = await osm(boxesAround(runs.map((f) => middleOf(f.geometry)), AREA_MARGIN), SKI_AREAS.rules);
    const areas = await SKI_AREAS.shapes(found, outlineOf || (async () => null));
    const inside = skiAreasOf(runs, areas);
    for (const f of runs) {
      const a = inside.get(f);
      set(f, "inArea", a === undefined ? "no" : "yes");
      if (a) set(f, "area", a); // (unnamed: just "in a ski area")
    }
    return { stats: { skiAreas: areas.length } };
  },
};
