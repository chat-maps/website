// What an unnamed thing is inside, as a stand-in for its name: a playground
// with no name of its own is labelled after the park or school it's in
// ("Argyle Park"). Shown in italics, so it isn't taken for an OSM name. Issue #158.
//
// One table: the kinds of thing named this way, and the kinds of named area
// that can name them, best first.

import { inArea } from "../../core/area.js";
import { areaOf } from "../../core/adjoin.js";
import { esc } from "../../core/featureinfo.js";
import { matchRules } from "../../core/rules.js";
import { pointFor } from "../inside/index.js";

// Best first: a park or a school says where a playground is better than a
// shopping centre, and that better than a subdivision does (landuse=residential names are sometimes a whole subdivision's).
export const CONTAINERS = [
  { rules: [{ leisure: "park", name: "*" }], kind: "park" },
  { rules: [{ amenity: "school", name: "*" }], kind: "school" },
  { rules: [{ leisure: "nature_reserve", name: "*" }], kind: "nature reserve" },
  { rules: [{ amenity: "community_centre", name: "*" }, { amenity: "place_of_worship", name: "*" }, { landuse: "religious", name: "*" }], kind: "community centre" },
  { rules: [{ leisure: "resort", name: "*" }, { tourism: "camp_site", name: "*" }, { tourism: "caravan_site", name: "*" }], kind: "resort or campground" },
  { rules: [{ shop: "mall", name: "*" }, { landuse: "retail", name: "*" }], kind: "shopping centre" },
  { rules: [{ landuse: "residential", name: "*" }], kind: "residential area" },
];

export const KINDS = [{ leisure: "playground" }];

const asks = (layer) => KINDS.some((k) => Object.entries(k).every(([key, v]) => [].concat(layer?.tags?.[key] ?? []).length === 1 && [].concat(layer.tags[key])[0] === v));
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

/**
 * The named area each unnamed thing is inside: Map of feature ->
 * { name, kind, ref }, by CONTAINERS' order, then the smallest.
 */
export function containersOf(things, found) {
  const tests = CONTAINERS.map((c, order) => ({ ...c, order, test: matchRules(c.rules) }));
  const areas = found.flatMap((f) => {
    const c = isArea(f.geometry) && tests.find((t) => t.test(f.properties));
    return c ? [{ f, c, size: areaOf(f.geometry) }] : [];
  }).sort((a, b) => a.c.order - b.c.order || a.size - b.size);
  const out = new Map();
  for (const t of things) {
    if (t.properties.name) continue;
    const pt = pointFor(t.geometry);
    const a = pt && areas.find((a) => a.f !== t && inArea(pt, [a.f.geometry]));
    if (a) out.set(t, { name: String(a.f.properties.name).trim(), kind: a.c.kind, ref: ref(a.f) });
  }
  return out;
}

// The box around the things, a little bigger: the areas they're in reach past them.
function searchBox(things) {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const t of things) {
    const p = pointFor(t.geometry);
    if (!p) continue;
    w = Math.min(w, p[0]); s = Math.min(s, p[1]); e = Math.max(e, p[0]); n = Math.max(n, p[1]);
  }
  const m = 0.002;
  return [w - m, s - m, e + m, n + m];
}

const WHY = "the named park, school or other area it's in: it has no name of its own in OpenStreetMap";

export default {
  id: "within",
  name: "What it's in",
  appliesTo: asks,
  fields: () => ({
    in: { label: "in", why: WHY, popup: "end", filter: false, format: (v, p) => `${esc(v)}${p["_within.kind"] === "school" ? " (school grounds: may be closed to the public in school hours)" : ""}` },
  }),
  // A stand-in for its name (js/plugins/index.js): labelled, and listed, in italics.
  standInOf: (p) => (!p.name && typeof p["_within.in"] === "string" ? { name: p["_within.in"], ref: p["_within.ref"] } : null),
  async enrich(features, { osm, set }) {
    const things = features.filter((f) => !f.properties.name && pointFor(f.geometry));
    if (!things.length || !osm) return;
    const found = await osm(searchBox(things), CONTAINERS.flatMap((c) => c.rules));
    for (const [t, c] of containersOf(things, found)) {
      set(t, "in", c.name);
      set(t, "kind", c.kind);
      set(t, "ref", c.ref);
    }
    return { stats: { within: found.length } };
  },
};
