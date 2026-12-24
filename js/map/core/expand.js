// Things cut by the area's outline (ski runs into the next valley, bus
// routes into the next city): which places to add to show them whole.
// What's offered depends on what's cut: for ski runs and lifts, the ski
// areas they lie in (landuse=winter_sports: "Espace Liberté", "Les Portes
// du Soleil"); otherwise the neighbouring places of the same kind as the
// area's (communes, cities). A place is offered when it alone would make
// enough cut things whole: a route that runs on far beyond (an intercity
// bus) never counts, so nothing snowballs.

import { inArea } from "../../shared/area.js";
import { placesFor, placesLike } from "../plugins/index.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
// Boundaries, and areas drawn as one way (a ski area, a park), named as the
// place index names them ("r123", "w456").
const osmOf = (f) => ({ relation: "r", way: "w" })[f.properties["@type"]] + f.properties["@id"];
const groupsOf = (f) => (f.properties._joined || "").trim().split(" ").filter(Boolean);
const lineParts = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);

/** A cut thing must lie wholly in a place for it to count. At least this many make an offer. */
export const MIN_COMPLETED = 3;

/**
 * What to offer for a layer: the kind of place its plugins say ("winter_sports",
 * ski areas, for runs and lifts: js/map/plugins/), "admin" (neighbouring places) for
 * routes, or null: layers of plain ways (streets, bike lanes) would poke out
 * one block all along the edge.
 */
export function offerKind(layer) {
  const t = layer?.tags || {};
  const own = layer && placesFor(layer);
  if (own) return own.kind;
  if (t.type === "route") return "admin";
  return null;
}

/**
 * For a layer whose things are themselves places (a layer of ski areas):
 * that kind. A cut one is offered as it is (see cutAreas), not the places
 * around it.
 */
export function selfKind(layer) {
  return placesLike(layer)?.kind || null;
}

/**
 * The layer's areas (kept whole: js/shared/area.js clips lines only) that
 * reach outside the area: 5% or more of a grid of points in them outside
 * (not their outline's points: an area shares stretches of outline with
 * the area's places, where a point may fall either side). Each with those
 * points, as cutThings gives them: offers and completedBy take either.
 */
export function cutAreas(fc, area) {
  const things = new Map();
  for (const f of fc?.features || []) {
    const g = f.geometry;
    if (g?.type !== "Polygon" && g?.type !== "MultiPolygon") continue;
    const pts = gridIn(g, boxOf(g));
    const outside = pts.filter((p) => !inArea(p, area));
    if (outside.length && outside.length >= 0.05 * pts.length) things.set(ref(f), { features: [f], points: outside });
  }
  return things;
}

/** The cut areas themselves (from cutAreas), as places to offer: named ways and relations. */
export function areaCandidates(things, kind) {
  const out = [];
  for (const { features: [f] } of things.values()) {
    if (!f.properties?.name || !["way", "relation"].includes(f.properties["@type"])) continue;
    const bbox = boxOf(f.geometry);
    out.push({ osm: osmOf(f), name: f.properties.name, kind, bbox, area: boxArea(bbox), geometry: f.geometry });
  }
  return out;
}

const metres = (a, b) => Math.hypot((b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * 110540);

// Points along a part outside the area, every `step` m, not within `edge` m
// of its ends (one end is on the outline, where it's in the area and its
// neighbour both, or neither); a short part: its middle.
function pointsAlong(line, step = 150, edge = 40) {
  const d = [0];
  for (let i = 1; i < line.length; i++) d.push(d[i - 1] + metres(line[i - 1], line[i]));
  const len = d.at(-1);
  const at = (x) => {
    let i = 1;
    while (i < line.length - 1 && d[i] < x) i++;
    const t = d[i] === d[i - 1] ? 0 : (x - d[i - 1]) / (d[i] - d[i - 1]);
    return [line[i - 1][0] + t * (line[i][0] - line[i - 1][0]), line[i - 1][1] + t * (line[i][1] - line[i - 1][1])];
  };
  if (len <= 2 * edge) return [at(len / 2)];
  const out = [];
  for (let x = edge; x <= len - edge; x += step) out.push(at(x));
  out.push(at(len - edge));
  return out;
}

/**
 * The layer's things cut by the outline: a thing (a run in pieces, as
 * js/map/core/joined.js joins them, or a way, or a route) whose parts reach outside
 * the area, with points along those parts.
 * @returns {Map<string, { features: GeoJSON.Feature[], points: number[][] }>}
 */
export function cutThings(fc) {
  const things = new Map();
  for (const f of fc?.features || []) {
    if (!f.properties?._outside) continue;
    const gs = groupsOf(f);
    for (const k of gs.length ? gs : [ref(f)]) {
      if (!things.has(k)) things.set(k, { features: [], points: [] });
      const t = things.get(k);
      t.features.push(f);
      for (const l of lineParts(f.geometry)) t.points.push(...pointsAlong(l));
    }
  }
  return things;
}

/**
 * The places worth offering: each with the cut things it alone would make
 * whole (every point of their outside parts in it), most first. Places
 * already in the area, declined, or too large (`tooBig`) aren't offered.
 * @param {Map} things  from cutThings
 * @param {{ osm: string, geometry: object }[]} candidates
 */
export function offers(things, candidates, { have = [], declined = [], min = MIN_COMPLETED } = {}) {
  const out = [];
  for (const c of candidates) {
    if (have.includes(c.osm) || declined.includes(c.osm) || c.tooBig) continue;
    const g = [c.geometry]; // (one array: inArea indexes it once)
    const keys = [...things].filter(([, t]) => t.points.length && t.points.every((p) => inArea(p, g))).map(([k]) => k);
    if (keys.length >= min) out.push({ ...c, completes: keys });
  }
  // A bigger place (Les Portes du Soleil) that completes nothing more than
  // a smaller one in it (Espace Liberté) isn't worth its size.
  const kept = out.filter((c) => !out.some((o) => o !== c && o.area < c.area && c.completes.every((k) => o.completes.includes(k))));
  return kept.sort((a, b) => b.completes.length - a.completes.length || a.area - b.area);
}

/** Which cut things a set of places would make whole together (for the preview). */
export function completedBy(things, places) {
  const gs = places.map((p) => p.geometry);
  return [...things].filter(([, t]) => t.points.length && t.points.every((p) => inArea(p, gs))).map(([k]) => k);
}

/** A rough size, in square degrees, for comparing places. */
export function boxArea([w, s, e, n]) {
  return (e - w) * (n - s);
}

/** What findCandidates has looked up: the places found, and each cell's places. */
export const placeCache = () => ({ places: new Map(), cells: new Map() });

/**
 * The places at the cut things' points, looked up as few times as can be:
 * a point in a place already found isn't looked up, nor one near a point
 * that was. Only relations (their outlines are what an area is made of).
 * Lookups run `parallel` at a time, at points `apart` cells or more apart
 * (near ones are likely in the same place). `cache` (from placeCache, kept
 * between calls for the same kind of place) remembers the places found and
 * each cell looked up, so a second layer in the same area needs few
 * lookups or none.
 * @param {(p: number[]) => Promise<GeoJSON.Feature[]>} at  the places at a point
 * @returns {Promise<{ osm, name, kind, bbox, area, geometry }[]>}
 */
export async function findCandidates(things, at, { kind = "", maxLookups = 40, cell = 0.01, parallel = 4, apart = 5, cache = placeCache() } = {}) {
  const found = new Map();
  const tried = new Set();
  const cellOf = (p) => [Math.round(p[0] / cell), Math.round(p[1] / cell)];
  const take = (fs) => {
    // (Each with its geometry in one array, kept: inArea indexes an array once.)
    const usable = (f) => (f.properties["@type"] === "relation" || f.properties["@type"] === "way") && f.properties.name;
    for (const f of fs) if (usable(f) && !cache.places.has(osmOf(f))) cache.places.set(osmOf(f), { f, g: [f.geometry] });
    for (const f of fs) {
      if (!usable(f)) continue;
      const osm = osmOf(f);
      if (found.has(osm)) continue;
      const bbox = boxOf(f.geometry);
      found.set(osm, { osm, name: f.properties.name, kind, bbox, area: boxArea(bbox), geometry: f.geometry, g: [f.geometry] });
    }
  };
  const result = () => [...found.values()].map(({ g, ...c }) => c);
  let lookups = 0;
  let pending = [...things.values()].flatMap((t) => t.points);
  while (pending.length) {
    const batch = [];
    const later = [];
    for (const p of pending) {
      if ([...found.values()].some((c) => inArea(p, c.g))) continue;
      // In a place found before (for another layer): that's the place.
      const seen = [...cache.places.values()].filter((c) => inArea(p, c.g));
      if (seen.length) {
        take(seen.map((c) => c.f));
        continue;
      }
      const [cx, cy] = cellOf(p);
      const k = `${cx},${cy}`;
      if (tried.has(k)) continue;
      if (cache.cells.has(k)) {
        tried.add(k);
        take(await cache.cells.get(k));
        continue;
      }
      if (batch.length >= parallel || batch.some((b) => Math.abs(b.cx - cx) < apart && Math.abs(b.cy - cy) < apart)) {
        later.push(p);
        continue;
      }
      if (lookups + batch.length >= maxLookups) break;
      tried.add(k);
      batch.push({ p, k, cx, cy });
    }
    if (!batch.length) break;
    lookups += batch.length;
    const got = batch.map(({ p, k }) => {
      const r = at(p);
      cache.cells.set(k, r);
      r.catch(() => cache.cells.delete(k));
      return r;
    });
    for (const fs of await Promise.all(got)) take(fs);
    pending = later;
  }
  return result();
}

// A 15 by 15 grid of points over the box, those in the geometry.
function gridIn(geometry, [w, s, e, n]) {
  const g = [geometry];
  const pts = [];
  for (let i = 0.5; i < 15; i++) for (let j = 0.5; j < 15; j++) {
    const p = [w + ((e - w) * i) / 15, s + ((n - s) * j) / 15];
    if (inArea(p, g)) pts.push(p);
  }
  return pts;
}

function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  for (const poly of polys) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
}

/**
 * The places without those inside another of them (Espace Liberté, with
 * Les Portes du Soleil): adding both is adding the bigger one. Inside: 95%
 * of a grid of points in it are in the other (not its outline's points:
 * places in one another share stretches of outline, where a point may fall
 * either side).
 */
export function withoutNested(places) {
  return places.filter((c) => !places.some((o) => {
    if (o === c || o.area < c.area) return false;
    const pts = gridIn(c.geometry, c.bbox);
    const g = [o.geometry];
    return pts.length > 0 && pts.filter((p) => inArea(p, g)).length >= 0.95 * pts.length;
  }));
}
