// SPDX-License-Identifier: AGPL-3.0-only
// Chain or independent, for shops and places to eat and drink: "independent
// restaurants in Waterloo", "coffee shops coloured by chain or not". Issue #249.
//
//   chain        it has a brand (brand or brand:wikidata), or another place
//                of the layer with its name has one (a Tim Hortons not tagged
//                like the others)
//   local chain  no brand, but its name is on places of the layer at least
//                LOCAL_APART metres apart (City Pizza at five corners of town;
//                also a real chain whose brand tags are missing)
//   independent  named, and neither
//   unknown      no name and no brand: it can't say
//
// Only the layer's things count, in the map's area: a chain with one shop
// there and no brand tags reads as independent. Places a few metres apart with
// one name are one place mapped twice (a point and its building), not a chain.

const SHOP_AMENITIES = ["restaurant", "fast_food", "cafe", "bar", "pub", "ice_cream", "food_court", "biergarten", "pharmacy", "bank", "fuel", "car_rental", "cinema"];
const appliesTo = (layer) => !layer.source && (layer.tags?.shop !== undefined || [].concat(layer.tags?.amenity ?? []).some((v) => SHOP_AMENITIES.includes(v)));

/** Metres apart two places with one name must be, to be two places. */
export const LOCAL_APART = 150;

const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hasBrand = (p) => !!(text(p.brand) || text(p["brand:wikidata"]));
/** A name as compared: "Café Pyrus" and "cafe pyrus", "Zack's" and "Zacks". */
export const nameKey = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’'`.]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function pointOf(g) {
  let c = g?.coordinates;
  while (Array.isArray(c?.[0])) c = c[0];
  return Array.isArray(c) && Number.isFinite(c[0]) ? c : null;
}
const metres = ([x1, y1], [x2, y2]) => {
  const k = Math.cos(((y1 + y2) / 2) * (Math.PI / 180));
  return Math.hypot((x2 - x1) * k, y2 - y1) * 111320;
};

/** Each feature's class: Map of feature -> "chain" | "local" | "independent" | "unknown". */
export function chainsOf(features) {
  const byName = new Map();
  for (const f of features) {
    const n = text(f.properties.name);
    if (!n) continue;
    const k = nameKey(n);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(f);
  }
  const of = new Map();
  for (const fs of byName.values()) {
    const branded = fs.some((f) => hasBrand(f.properties));
    const pts = fs.map((f) => pointOf(f.geometry)).filter(Boolean);
    const apart = !branded && pts.some((p, i) => pts.slice(i + 1).some((q) => metres(p, q) >= LOCAL_APART));
    for (const f of fs) of.set(f, branded ? "chain" : apart ? "local" : "independent");
  }
  for (const f of features) if (!of.has(f)) of.set(f, hasBrand(f.properties) ? "chain" : "unknown");
  return of;
}

const WHY = "chain: it has a brand in OpenStreetMap, or a place of the same name here has; local chain: no brand, but the same name at places apart here; independent: neither";

export default {
  id: "chain",
  name: "Chain or independent",
  appliesTo,
  fields: {
    kind: {
      label: "chain or independent", why: WHY, popup: "end", selfNamed: true,
      classes: [
        { value: "chain", label: "chain", color: "#7c3aed" },
        { value: "local", label: "local chain", color: "#f59e0b", text: "local chain: the same name at more than one place here, with no brand" },
        { value: "independent", label: "independent", color: "#16a34a" },
        { value: "unknown", label: "no name or brand", color: "#d1d5db" },
      ],
      missing: "unknown",
      breakdown: true,
      breakdownWhy: WHY,
      colorBy: "colour by chain or independent",
      colorByWhy: "chains purple, local chains amber, independents green",
    },
  },
  enrich(features, { set }) {
    for (const [f, v] of chainsOf(features)) set(f, "kind", v);
  },
};
