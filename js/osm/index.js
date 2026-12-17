// SPDX-License-Identifier: AGPL-3.0-only
// A prototype (#423): OpenStreetMap, the planet, for code to query: the app's data access
// (the goblin sidecar, js/goblin; the name index, js/goblin/names.js; places and their
// outlines; the catalog of what things are called) behind one object, and spatial
// operations on what it gives (./ops.js). Static files read by byte range: no server.
//   const osm = await openPlanet();
//   const town = await osm.area("Guelph");
//   const cafes = await osm.features({ area: town, concept: "cafes" });
// Not a promise of anything yet: names and shapes here may change.

import { openGoblin } from "../goblin/index.js";
import { hintsOf } from "../goblin/themes.js";
import { plannedBy } from "../goblin/plan.js";
import { filterFor } from "../core/filters.js";
import { keepInArea, boxPolygon } from "../core/area.js";
import { prepareCatalog, resolveFeature } from "../core/catalog.js";
import { searchPlaces } from "../core/places.js";
import { boundaryOf } from "../core/boundaries.js";
import { nameSearch } from "../core/namesearch.js";
import * as ops from "./ops.js";

export const BASE = "https://files.furfle.com/site/goblin";
// The builds read unless others are named: the sidecar, its name index.
export const DEFAULTS = { sidecar: "planet-20261216", names: "planet-names-20261216" };
const CATALOG = new URL("../../data/catalog.json", import.meta.url);

/**
 * The planet's data, opened (its sidecar's index; the rest when first asked).
 * @param {{ sidecar?: string, names?: string|null, fetch?: typeof fetch }} [o]  builds by name
 *   (files.furfle.com/site/goblin/<name>); names: null for no name index
 */
export async function openPlanet({ sidecar = DEFAULTS.sidecar, names: namesBuild = DEFAULTS.names, fetch: fetchFn = globalThis.fetch } = {}) {
  const goblin = await openGoblin(`${BASE}/${sidecar}`, { fetch: fetchFn });
  const index = namesBuild ? nameSearch(`${BASE}/${namesBuild}`, { fetch: fetchFn }) : null;
  let catalog = null;
  // (In Node, from the file: fetch reads no file: URLs.)
  const readCatalog = CATALOG.protocol === "file:"
    ? () => import("node:fs/promises").then((fs) => fs.readFile(CATALOG, "utf8")).then(JSON.parse)
    : () => fetchFn(CATALOG).then((r) => { if (!r.ok) throw new Error(`catalog: HTTP ${r.status}`); return r.json(); });
  const catalogOf = () => (catalog ||= readCatalog().then(prepareCatalog).catch((err) => { catalog = null; throw err; }));

  // Where a query looks: its area's box and outline, or its box.
  const where = (q) => {
    const area = q.area || null;
    const bbox = q.bbox || area?.bbox;
    if (!bbox) throw new Error("osm: say where: { bbox: [w, s, e, n] } or { area: await osm.area(…) }");
    return { bbox, outline: area ? [area.geometry || boxPolygon(area.bbox)] : null };
  };
  // What a query asks for, as the app's layer filter (js/core/filters.js "layer").
  const what = async (q) => {
    if (q.rules) return { spec: ["rules", q.rules], label: "rules" };
    if (q.concept) {
      const c = await concept(q.concept);
      if (!c) throw new Error(`osm: no concept like "${q.concept}" (try tags: { … })`);
      return { spec: ["layer", { tags: c.tags, not: c.not, also: c.also, types: c.types }], label: c.name };
    }
    if (q.tags) return { spec: ["layer", { tags: q.tags, not: q.not, also: q.also, types: q.types || "nwr" }], label: JSON.stringify(q.tags) };
    throw new Error("osm: say what: { concept: \"cafes\" }, { tags: { amenity: \"cafe\" } } or { rules: [...] }");
  };

  /** What `phrase` means, from the app's catalog: { id, name, tags, not?, also?, types }, or null. */
  async function concept(phrase) {
    const r = resolveFeature(await catalogOf(), phrase, null);
    return r && r.conceptId ? { id: r.conceptId, name: r.conceptName, tags: r.tags, ...(r.not ? { not: r.not } : {}), ...(r.also ? { also: r.also } : {}), types: r.types } : null;
  }

  /** What a query would read, before reading it: { tiles, bytes }. */
  async function estimate(q) {
    const { bbox } = where(q);
    const { spec } = await what(q);
    const plan = await plannedBy(goblin, bbox, spec);
    return { tiles: goblin.tilesFor(bbox).length, bytes: plan.bytes };
  }

  /**
   * Features, as GeoJSON: those matching what's asked for, in the box or the area.
   * Shapes are the sidecar's: simplified to ~5 m; and a feature the basemap's tiles
   * draw (most buildings, lakes, woods) as only its point here (#423).
   * @param {object} q  where: bbox or area; what: concept, tags (+ not, also, types) or rules;
   *   budget: { bytes } to read at most (more: an error saying how much); onProgress, signal
   */
  async function features(q) {
    const { bbox, outline } = where(q);
    const { spec, label } = await what(q);
    if (q.budget?.bytes) {
      const { bytes } = await plannedBy(goblin, bbox, spec);
      if (bytes > q.budget.bytes) throw Object.assign(new Error(`osm: ${label} here would read ${(bytes / 1e6).toFixed(1)} MB, over the budget of ${(q.budget.bytes / 1e6).toFixed(1)} MB`), { bytes });
    }
    const fc = await goblin.query({ bbox, filter: filterFor(spec), ...hintsOf(spec), onProgress: q.onProgress, signal: q.signal });
    const kept = keepInArea(fc, outline);
    return { type: "FeatureCollection", features: kept.features, stats: { ...fc.stats, query: label } };
  }

  /** A place and its outline: { osm, name, kind, context, bbox, geometry } (best match), or null. */
  async function area(name, { near } = {}) {
    const [p] = await searchPlaces(name, { limit: 1, ...(near ? { near } : {}), fetch: fetchFn });
    if (!p) return null;
    const b = p.osm?.startsWith("r") ? await boundaryOf(p.osm, { fetch: fetchFn }).catch(() => null) : null;
    return { osm: p.osm, name: p.name, kind: p.kind, context: p.context, bbox: p.bbox, geometry: b?.geometry || boxPolygon(p.bbox), children: b?.properties?.children ? [...b.properties.children] : [] };
  }
  /** The places inside an area (its neighbourhoods, a county's towns), each with its outline. */
  async function areasIn(a) {
    const kids = a.children || [];
    return (await Promise.all(kids.map(async (c) => ({ ...c, geometry: (await boundaryOf(c.osm, { fetch: fetchFn }).catch(() => null))?.geometry || boxPolygon(c.bbox) }))));
  }

  // The name index: places by name, suggestions, addresses, where streets meet.
  const need = () => { if (!index) throw new Error("osm: opened without a name index"); return index; };
  const box = (o) => o.bbox || o.area?.bbox;
  const outlineOf = (o) => (o.area ? [o.area.geometry || boxPolygon(o.area.bbox)] : null);
  const fc = (features) => ({ type: "FeatureCollection", features });
  const names = {
    /** Places called `name` (or with it as words of a longer name). */
    find: async (name, o = {}) => fc(await need().named(name, { bbox: box(o), area: outlineOf(o) })),
    /** Places to suggest as `typed` is typed, likeliest first. */
    suggest: async (typed, o = {}) => fc(await need().like(typed, { bbox: box(o), area: outlineOf(o), near: o.near || centre(box(o)) })),
    /** Places at an address ("35 dekay"). */
    address: async (text, o = {}) => {
      const m = /^\s*(\d+\w?)\s+(.+)$/.exec(text);
      if (!m) throw new Error(`osm: "${text}" isn't a number and a street`);
      return fc(await need().addresses(m[1], m[2], { bbox: box(o), area: outlineOf(o) }));
    },
    /** Where a street meets another ("king", "university"). */
    crossing: async (a, b, o = {}) => fc(await need().crossings(a, b, { bbox: box(o), area: outlineOf(o), best: true })),
    /** What's been read: { bytes, requests }. */
    traffic: async () => need().traffic(),
  };

  return { info: goblin.info, builds: { sidecar, names: namesBuild }, concept, estimate, features, area, areasIn, names, ops };
}

const centre = (b) => (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : undefined);
