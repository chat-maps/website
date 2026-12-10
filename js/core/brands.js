// Lists of brands built from data (tools/brands/brand-lists.mjs: convenience
// stores that are grocers, chemists that are pharmacies). The catalog names a
// list in a layer's other patterns ({ shop: "convenience", "brand:wikidata":
// "@grocery-brands" }); when the layer is fetched, the name is swapped for
// the brands of the map's countries, or of the world when a place's country
// isn't known (issue #7). data/brand-lists.json (tools/build-catalog.mjs):
// { countries: { "r2202162": "FR", … }, "@grocery-brands": { "*": [qid, …],
// "FR": [qid, …], … }, … }.

export async function loadBrandLists(url = "data/brand-lists.json", fetchFn = globalThis.fetch) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`brand lists: HTTP ${res.status}`);
  return res.json();
}

/**
 * A place's country: the code of the nearest of itself and its parents
 * (nearest first) that has one, the way the lists were counted: Réunion
 * (RE), not France. Null if none has.
 */
export function countryOf(osm, parents, countries) {
  for (const id of [osm, ...(parents || [])]) if (countries[id]) return countries[id];
  return null;
}

const isList = (v) => typeof v === "string" && v.startsWith("@");

/** Whether a layer names a list of brands. */
export const namesBrands = (layer) => (layer.also || []).some((p) => Object.values(p).some(isList));

/**
 * The layer with each list's name swapped for its brands in the countries
 * `codes` (all of them; null: worldwide). A pattern with no brands left is
 * dropped, as is one whose list isn't known (no `lists`).
 */
export function withBrands(layer, codes, lists) {
  if (!namesBrands(layer)) return layer;
  const brands = (name) => {
    const l = lists?.[name];
    if (!l) return [];
    return codes ? [...new Set(codes.flatMap((c) => l[c] || []))] : l["*"] || [];
  };
  const also = [];
  for (const p of layer.also) {
    const q = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, isList(v) ? brands(v) : v]));
    if (Object.values(q).every((v) => !Array.isArray(v) || v.length)) also.push(q);
  }
  const out = { ...layer, also };
  if (!also.length) delete out.also;
  return out;
}
