// How many each holds, from its capacity tag: a bike rack's spaces, a car
// park's, an EV charger's charging points. The layer's panel can sort by it
// ("most spaces") and adds it up ("1,240 spaces · 85 of 120 say how many").
// Issue #6.
//
// One table, by the tags a layer asks for: adding a kind of place is a row.

// Shares are of OpenStreetMap's features of that kind with capacity, worldwide (taginfo).
export const KINDS = [
  { match: { amenity: "bicycle_parking" }, one: "space", many: "spaces", why: "capacity: how many bikes it holds; about three quarters of bike parking says" },
  { match: { amenity: "parking" }, one: "space", many: "spaces", why: "capacity: how many cars it holds" },
  { match: { amenity: "charging_station" }, one: "charging point", many: "charging points", why: "capacity: how many vehicles can charge at once; about three quarters of charging stations say" },
  { match: { leisure: "stadium" }, one: "seat", many: "seats", why: "capacity: how many people it seats" },
];

const asksFor = (layer, kind) => Object.entries(kind.match).every(([k, v]) => [].concat(layer?.tags?.[k] ?? []).length === 1 && [].concat(layer.tags[k])[0] === v);
export const kindFor = (layer) => (layer?.tags && layer.tags.capacity === undefined ? KINDS.find((k) => asksFor(layer, k)) || null : null);

/** A capacity tag's number: "12", "1,200"; null for anything else ("~20", "yes", "10;4"). */
export function capacityOf(v) {
  const m = /^\s*(\d{1,3}(?:,\d{3})+|\d+)\s*$/.exec(String(v ?? ""));
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

const field = (k) => ({
  label: "capacity", why: k.why, popup: "top", type: "number", value: (p) => capacityOf(p.capacity),
  format: (v) => `${Number(v).toLocaleString("en")} ${v === 1 ? k.one : k.many}`,
  fact: true, sort: `most ${k.many}`, total: k.many,
});

export default {
  id: "capacity",
  name: "Capacity",
  appliesTo: (layer) => !!kindFor(layer),
  fields: (ctx = {}) => ({ capacity: field(kindFor(ctx.layer) || KINDS[0]) }),
  enrich() {},
};
