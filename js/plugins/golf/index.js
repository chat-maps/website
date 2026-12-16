// SPDX-License-Identifier: AGPL-3.0-only
// Golf courses (leisure=golf_course): their holes and par, from the holes
// OpenStreetMap maps inside them (golf=hole: a line from tee to green, with
// its ref and par), as the ski area plugin does a ski area's runs. A course
// is rarely tagged with its holes or par itself. One with no holes mapped is
// most often a driving range, practice area or indoor golf, but may be a
// course whose holes nobody has mapped yet. Issue #155.
//
// Also the holes themselves, drawn ("golf holes at Rockway"): each named for
// its number and par, "Hole 7 · par 4", where it has no name of its own.

import { inArea } from "../../core/area.js";
import { searchBox } from "../skiarea/index.js";

const RULES = [{ golf: "hole" }];
const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
/** A hole's par: 3, 4, 5 (or 6); null for anything else ("4;5", "yes"). */
export const parOf = (v) => (/^\s*[3-6]\s*$/.test(String(v ?? "")) ? Number(v) : null);

/**
 * Each course's holes found inside it: Map of course -> { holes, par (the sum
 * of the holes' pars, if every hole says), refs }. A hole counts for the course its
 * middle is in.
 */
export function holesOf(courses, found) {
  const holes = found.filter((f) => f.properties.golf === "hole" && f.properties["@type"] !== "relation" && lineParts(f.geometry).length);
  const out = new Map();
  for (const c of courses) {
    if (!isArea(c.geometry)) continue;
    const outline = [c.geometry]; // (one array: inArea indexes it once)
    let n = 0, par = 0, pars = 0;
    const refs = new Set();
    let again = false;
    for (const h of holes) {
      const line = lineParts(h.geometry)[0];
      const mid = line[Math.floor(line.length / 2)];
      if (!inArea(mid, outline)) continue;
      n++;
      const p = parOf(h.properties.par);
      if (p) { par += p; pars++; }
      const ref = String(h.properties.ref ?? "").trim();
      if (ref && refs.has(ref)) again = true;
      refs.add(ref);
    }
    // No par where a hole number comes twice: the outline holds more than one
    // course (Doon Valley, Kitchener: an 18, a 9 and a par-3 9), and their sum means nothing.
    out.set(c, { holes: n, par: n && pars === n && !again ? par : null });
  }
  return out;
}

const WHY = "the holes (golf=hole) OpenStreetMap has inside its outline";

export default {
  id: "golf",
  name: "Golf course holes and par",
  busy: "finding each golf course's holes",
  appliesTo: (layer) => !layer.source && [].concat(layer.tags?.leisure ?? []).includes("golf_course"),
  fields: {
    summary: { label: "has", why: WHY, popup: false, fact: true },
    holes: { label: "holes", why: WHY, popup: "top", type: "number", sort: "most holes", format: (v) => `${v} ${v === 1 ? "hole" : "holes"}` },
    par: { label: "par", why: `${WHY}: the sum of their pars, where every hole says`, popup: "top", type: "number", format: (v) => `par ${v}` },
    mapped: {
      label: "holes mapped", why: `${WHY}. None: most often a driving range, practice area or indoor golf, or a course whose holes aren't mapped`, popup: false, selfNamed: true,
      classes: [
        { value: "yes", label: "holes mapped", color: "#15803d" },
        // (Other words for it, for the chat: "hide the driving ranges".)
        { value: "no", label: "driving range or practice", words: ["driving range", "range", "practice area", "practice range", "practice facility"], color: "#a3a3a3", text: "no holes mapped: most often a driving range, practice area or indoor golf, sometimes a course whose holes aren't mapped" },
      ],
      missing: "no",
      breakdown: true,
      breakdownWhy: `${WHY}: none, most often a driving range, practice area or indoor golf`,
      colorBy: "colour by holes mapped",
      colorByWhy: "courses with holes mapped green, the others grey",
    },
  },
  async enrich(features, { bbox, osm, set }) {
    const courses = features.filter((f) => isArea(f.geometry));
    if (!courses.length || !osm) return;
    const boxes = searchBox(courses, bbox);
    const found = boxes.length ? await osm(boxes, RULES) : [];
    for (const [c, h] of holesOf(courses, found)) {
      set(c, "holes", h.holes || undefined);
      set(c, "par", h.par ?? undefined);
      set(c, "summary", h.holes ? [`${h.holes} ${h.holes === 1 ? "hole" : "holes"}`, h.par && `par ${h.par}`].filter(Boolean).join(" · ") : undefined);
      set(c, "mapped", h.holes ? "yes" : "no");
    }
    return { stats: { golf: found.length } };
  },
};

/** A hole's name, where it has none: its number and par ("Hole 7 · par 4"), else null. */
export function holeName(p) {
  if (p.golf !== "hole" || text(p.name)) return null;
  const ref = text(p.ref), par = parOf(p.par);
  return ref ? `Hole ${ref}${par ? ` · par ${par}` : ""}` : par ? `Par ${par} hole` : null;
}

export const holes = {
  id: "golfholes",
  name: "Golf holes",
  appliesTo: (layer) => !layer.source && [].concat(layer.tags?.golf ?? []).includes("hole"),
  fields: {},
  nameOf: (p) => holeName(p),
  enrich() {},
};
