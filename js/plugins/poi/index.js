// Places of interest: what kind each is, for the layer's panel. Restaurants
// by cuisine, places of worship by religion, pitches by sport: a count of
// each of the commonest ("12 Italian · 8 Pizza · 5 other · 30 no cuisine given")
// and the kind first under each one's name ("Pizza, Italian · 12 King St").
// Issue #6.
//
// One table, by the tags a layer asks for: adding a kind of place is a row.
// A layer whose tags already say the key (pizza places: cuisine=pizza) has
// nothing to break down, so it's left alone.

// Shares are of OpenStreetMap's features of that kind with the key, worldwide (taginfo).
export const KINDS = [
  { match: { amenity: ["restaurant", "fast_food", "cafe", "food_court"] }, key: "cuisine", label: "cuisine", why: "cuisine: about half of restaurants say" },
  { match: { amenity: "place_of_worship" }, key: "religion", label: "religion", why: "religion: almost all places of worship say" },
  { match: { leisure: "pitch" }, key: "sport", label: "sport", why: "sport: almost all pitches say" },
];

// Whether a layer asks for only this kind of place (all its tags' values among the kind's).
function asksFor(layer, kind) {
  const tags = layer?.tags || {};
  if (tags[kind.key] !== undefined) return false;
  return Object.entries(kind.match).every(([k, allowed]) => {
    const v = tags[k];
    if (v === undefined || v === "*") return false;
    return [].concat(v).every((x) => [].concat(allowed).includes(x));
  });
}
export const kindFor = (layer) => KINDS.find((k) => asksFor(layer, k)) || null;

const field = (k) => ({ label: k.label, why: k.why, popup: false, value: (p) => p[k.key], classes: "fit", multiple: true, breakdown: true, breakdownWhy: `${k.why}; a place with several counts in each`, fact: true });

export default {
  id: "poi",
  name: "Places of interest",
  appliesTo: (layer) => !!kindFor(layer),
  // The layer's kind's field; with no layer (a field looked up by key), every kind's.
  fields: (ctx = {}) => {
    const kinds = ctx.layer ? [kindFor(ctx.layer)].filter(Boolean) : KINDS;
    return Object.fromEntries(kinds.map((k) => [k.key, field(k)]));
  },
  enrich() {},
};
