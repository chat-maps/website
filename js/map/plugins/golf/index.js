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

import { inArea } from "../../../shared/area.js";
import { searchBox } from "../skiarea/index.js";

const RULES = [{ golf: "hole" }, { golf: "driving_range" }];
const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
/** A hole's par: 3, 4, 5 (or 6); null for anything else ("4;5", "yes"). */
export const parOf = (v) => (/^\s*[3-6]\s*$/.test(String(v ?? "")) ? Number(v) : null);

/** A hole's course, where a facility has several: its golf:course:name ("Red"), else "". */
const courseOf = (h) => text(h.properties["golf:course:name"]) || "";

/** Holes' par: the sum, if every hole says and no hole number comes twice (else null). */
function parSum(holes) {
  let par = 0;
  const refs = new Set();
  for (const h of holes) {
    const p = parOf(h.properties.par);
    if (!p) return null;
    par += p;
    const ref = String(h.properties.ref ?? "").trim();
    if (ref && refs.has(ref)) return null;
    refs.add(ref);
  }
  return holes.length ? par : null;
}

// A point well inside a feature, to say which course it's in: a node's own
// point; an area's outer ring's average (its corners lie on the course's edge).
function pointOf(g) {
  if (g?.type === "Point") return g.coordinates;
  const ring = g?.type === "Polygon" ? g.coordinates[0] : g?.type === "MultiPolygon" ? g.coordinates[0][0] : null;
  if (!ring?.length) return null;
  const pts = ring.length > 1 ? ring.slice(0, -1) : ring;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

/**
 * Each course's holes found inside it: Map of course -> { holes, par, courses,
 * range }. A hole counts for the course its middle is in. Where its holes say
 * which of the facility's courses they're on (golf:course:name) and name more
 * than one, `courses` has each one's { name, holes, par }, and `par` is left out: their sum means
 * nothing. So is it where a hole number comes twice: the outline holds more than
 * one course that the holes don't name (Doon Valley, Kitchener: an 18, a 9 and a
 * par-3 9). `range`: a driving range (golf=driving_range) is mapped inside.
 */
export function holesOf(courses, found) {
  const holes = found.filter((f) => f.properties.golf === "hole" && f.properties["@type"] !== "relation" && lineParts(f.geometry).length);
  const ranges = found.filter((f) => f.properties.golf === "driving_range").map((f) => pointOf(f.geometry)).filter(Boolean);
  const out = new Map();
  for (const c of courses) {
    if (!isArea(c.geometry)) continue;
    const outline = [c.geometry]; // (one array: inArea indexes it once)
    const inside = holes.filter((h) => {
      const line = lineParts(h.geometry)[0];
      return inArea(line[Math.floor(line.length / 2)], outline);
    });
    const byCourse = new Map();
    for (const h of inside) byCourse.set(courseOf(h), [...(byCourse.get(courseOf(h)) || []), h]);
    const several = byCourse.size > 1;
    out.set(c, {
      holes: inside.length,
      par: several ? null : parSum(inside),
      courses: several ? [...byCourse].map(([name, hs]) => ({ name: name || null, holes: hs.length, par: parSum(hs) })) : [],
      range: ranges.some((p) => inArea(p, outline)),
    });
  }
  return out;
}

const holesText = (n) => `${n} ${n === 1 ? "hole" : "holes"}`;

/** A course's line under its name: "18 holes · par 72"; "27 holes · Red 9, par 36 · White 9, par 35 · …". */
export function summaryOf(h) {
  if (!h.holes) return undefined;
  if (h.courses.length > 1) return [holesText(h.holes), ...h.courses.map((c) => `${c.name || "unnamed"} ${c.holes}${c.par ? `, par ${c.par}` : ""}`)].join(" · ");
  return [holesText(h.holes), h.par && `par ${h.par}`].filter(Boolean).join(" · ");
}

/** Its size, as golfers say it: "9", "18", "27" (27 or more), or "other" (fewer, or a count between: often partly mapped). */
export function sizeOf(n) {
  return n === 9 || n === 18 ? String(n) : n >= 27 ? "27" : n ? "other" : undefined;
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
    size: {
      label: "size", why: `${WHY}, counted`, popup: false,
      classes: [
        { value: "9", label: "9 holes", color: "#86efac" },
        { value: "18", label: "18 holes", color: "#16a34a" },
        { value: "27", label: "27 holes or more", color: "#14532d" },
        { value: "other", label: "another number of holes", text: "another number of holes: often a course only partly mapped", color: "#fbbf24" },
      ],
      breakdown: true,
      colorBy: "colour by size",
      colorByWhy: "9-hole courses light green, 18-hole darker, bigger darker still",
    },
    range: {
      label: "driving range", why: "a driving range (golf=driving_range) OpenStreetMap has inside its outline", popup: false,
      classes: [
        { value: "yes", label: "has a driving range", words: ["with a driving range", "have a driving range"], color: "#2563eb" },
        { value: "no", label: "no driving range mapped", words: ["without a driving range", "no driving range", "with no driving range"], color: "#a3a3a3" },
      ],
      missing: "no",
      breakdown: true,
      colorBy: "colour by driving range",
      colorByWhy: "courses with a driving range blue, the others grey",
    },
  },
  async enrich(features, { bbox, osm, set }) {
    const courses = features.filter((f) => isArea(f.geometry));
    // A course mapped as a point has nothing inside it to find: none of either, for its colour too.
    for (const f of features) if (!isArea(f.geometry)) { set(f, "mapped", "no"); set(f, "range", "no"); }
    if (!courses.length || !osm) return;
    const boxes = searchBox(courses, bbox);
    const found = boxes.length ? await osm(boxes, RULES) : [];
    for (const [c, h] of holesOf(courses, found)) {
      set(c, "holes", h.holes || undefined);
      set(c, "par", h.par ?? undefined);
      set(c, "summary", summaryOf(h));
      set(c, "mapped", h.holes ? "yes" : "no");
      set(c, "size", sizeOf(h.holes));
      set(c, "range", h.range ? "yes" : "no");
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

const boxArea = (g) => {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of (g.type === "Polygon" ? g.coordinates : g.coordinates.flat()).flat()) { w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y); }
  return (e - w) * (n - s);
};

/**
 * Each hole's course: Map of hole -> its course's name, and the facility's
 * course it's on where it says ("Doon Valley Golf Course", "Fox Run · Red"),
 * or null. A hole is in the course its middle is in (the smallest, if two overlap).
 */
export function coursesOf(holeFeatures, found) {
  const courses = found.filter((f) => [].concat(f.properties.leisure ?? []).includes("golf_course") && isArea(f.geometry))
    .map((c) => ({ c, name: text(c.properties.name), size: boxArea(c.geometry) }))
    .sort((a, b) => a.size - b.size);
  const out = new Map();
  for (const h of holeFeatures) {
    const line = lineParts(h.geometry)[0];
    const mid = line?.[Math.floor(line.length / 2)];
    const at = mid && courses.find((x) => inArea(mid, [x.c.geometry]));
    const parts = [at?.name, text(h.properties["golf:course:name"])].filter(Boolean);
    out.set(h, parts.length ? parts.join(" · ") : null);
  }
  return out;
}

const HOLE_WHY = "the golf course (leisure=golf_course) OpenStreetMap has it inside, and the course of it the hole says it's on (golf:course:name)";

export const holes = {
  id: "golfholes",
  name: "Golf holes",
  busy: "finding each hole's golf course",
  appliesTo: (layer) => !layer.source && [].concat(layer.tags?.golf ?? []).includes("hole"),
  fields: {
    // Under each hole's name, to find a course's holes by typing in the list ("rockway").
    course: { label: "course", why: HOLE_WHY, popup: "top", fact: true },
    par: { label: "par", why: "the hole's par (par)", popup: false, type: "number", format: (v) => `par ${v}` },
  },
  nameOf: (p) => holeName(p),
  async enrich(features, { osm, set }) {
    const hs = features.filter((f) => f.properties.golf === "hole");
    for (const h of hs) set(h, "par", parOf(h.properties.par) ?? undefined);
    const lines = hs.filter((h) => lineParts(h.geometry).length);
    if (!lines.length || !osm) return;
    // The courses round the holes: the holes' own box (a course's holes are inside it).
    let [w, so, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const h of lines) for (const [x, y] of lineParts(h.geometry).flat()) { w = Math.min(w, x); so = Math.min(so, y); e = Math.max(e, x); n = Math.max(n, y); }
    const found = await osm([[w, so, e, n]], [{ leisure: "golf_course" }]);
    for (const [h, name] of coursesOf(lines, found)) set(h, "course", name ?? undefined);
    return { stats: { golf: found.length } };
  },
};
