// Place search over the static index in data/places/ (built by
// tools/build-places.mjs from Overture divisions that came from OpenStreetMap,
// ranked by Wikidata QRank). No server: each search fetches one small shard.
//
// Shard files hold the places whose name starts with the same two letters
// (see nameKey), one per line, tab-separated:
//   osm  name  kind  context  w,s,e,n  qrankBucket  populationBucket
// osm is "r123" for a place with an OSM boundary relation, or "n456" for a
// city or town that OSM only has as a point; its box is then approximate.

// Index into this list is the "kind" column.
export const KINDS = ["", "country", "dependency", "region", "county", "localadmin", "locality", "megacity", "city", "town", "village", "hamlet"];
const KIND_LABEL = { localadmin: "municipality", locality: "place", megacity: "city" };

/** Lowercase, strip accents, and reduce to space-separated words (any script). */
export function normalize(s) {
  return String(s)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The shard a name (or query) belongs to: its first two letters, ignoring
 * spaces and punctuation, or for other scripts its first character's code point.
 */
export function nameKey(name) {
  const s = normalize(name).replace(/ /g, "");
  if (!s) return null;
  if (/^[a-z0-9]/.test(s)) return /^[a-z0-9]{2}/.test(s) ? s.slice(0, 2) : s[0];
  return "u" + s.codePointAt(0).toString(16);
}

export function parsePlace(line) {
  const [id, name, kind, context, bbox, q, p] = line.split("\t");
  return { osm: id, name, kind: KINDS[Number(kind)] || "", context, bbox: bbox.split(",").map(Number), q: Number(q), p: Number(p) };
}

/** "Kitchener (city) · Ontario, Canada" */
export function describePlace(place) {
  const kind = KIND_LABEL[place.kind] ?? place.kind;
  return `${place.name}${kind ? ` (${kind})` : ""}${place.context ? ` · ${place.context}` : ""}`;
}

// The query must start the name. Words after the name may narrow by context:
// "waterloo ontario", "london uk".
function matches(place, query) {
  const name = normalize(place.name);
  if (name.startsWith(query)) return true;
  if (!query.startsWith(name + " ")) return false;
  const context = normalize(place.context).split(" ");
  return query.slice(name.length + 1).split(" ").every((t) => context.some((w) => w.startsWith(t)));
}

// Rough distance in km from a point to a place's box (0 inside it).
function distanceKm([lon, lat], [w, s, e, n]) {
  const dx = Math.max(w - lon, 0, lon - e) * Math.cos((lat * Math.PI) / 180);
  const dy = Math.max(s - lat, 0, lat - n);
  return Math.hypot(dx, dy) * 111;
}

function score(place, query, near) {
  let s = place.q * 10 + place.p * 3 + (normalize(place.name) === query ? 120 : 0);
  // Nearby places first: up to the gap between a city and a world capital.
  if (near) s += Math.max(0, 60 - 15 * Math.log10(1 + distanceKm(near, place.bbox)));
  return s;
}

/**
 * Search places by name, as you type.
 * @param {string} query  e.g. "waterl", "waterloo ontario"
 * @param {object} [opts]
 * @param {number} [opts.limit=8]
 * @param {(url: string) => Promise<Response>} [opts.fetch]
 * @param {number[]} [opts.near]  [lon, lat] to favour nearby places, e.g. the map centre
 * @param {string} [opts.base]  URL of the index folder
 * @returns {Promise<object[]>} best first: { osm ("r123" boundary relation, or "n456" point only), name, kind, context, bbox [w,s,e,n] }
 */
export async function searchPlaces(query, { limit = 8, near, fetch: fetchFn = globalThis.fetch, base = "data/places/" } = {}) {
  const q = normalize(query);
  const key = nameKey(q);
  if (!key || (key.length < 2 && !key.startsWith("u"))) return []; // wait for a second letter
  const places = await loadShard(key, fetchFn, base);
  const seen = new Set();
  return places
    .filter((p) => matches(p, q))
    .map((p) => ({ p, s: score(p, q, near) }))
    .sort((a, b) => b.s - a.s || (a.p.osm < b.p.osm ? -1 : 1))
    .map((x) => x.p)
    .filter((p) => {
      // OSM sometimes has two relations for one place (e.g. Paris city and département).
      const k = `${p.name}|${p.context}|${p.bbox}`;
      return !seen.has(k) && seen.add(k);
    })
    .slice(0, limit);
}

const shardCache = new Map();

function loadShard(key, fetchFn, base) {
  const k = base + key;
  if (!shardCache.has(k)) {
    const p = fetchFn(`${base}${key}.tsv`)
      .then((res) => {
        if (res.status === 404) return "";
        if (!res.ok) throw new Error(`place index: HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => text.split("\n").filter(Boolean).map(parsePlace));
    p.catch(() => shardCache.delete(k));
    shardCache.set(k, p);
  }
  return shardCache.get(k);
}

/**
 * Look up place names (e.g. from the model): "Kitchener, Ontario, Canada",
 * else its first part, and a joined name such as "Kitchener-Waterloo" that
 * isn't a place itself becomes one place per word. Entries that are already
 * places pass through.
 * @param {(string|object)[]} names
 * @param {object} [opts]  as for searchPlaces (near, fetch, base)
 * @returns {Promise<{found: object[], missing: string[]}>}
 */
export async function findPlaces(names, opts = {}) {
  const one = async (q) => (await searchPlaces(q, { ...opts, limit: 1 }))[0];
  const find = async (name) => {
    const hit = (await one(name)) || (await one(name.split(",")[0]));
    if (hit) return [hit];
    const words = name.split(",")[0].split(/[\s\-–—&]+|\band\b/i).filter((w) => w.length > 1);
    const hits = words.length > 1 ? await Promise.all(words.map(one)) : [];
    return hits.length && hits.every(Boolean) ? hits : [];
  };
  const found = [];
  const missing = [];
  for (const p of names) {
    const hits = typeof p === "string" ? await find(p) : [p];
    if (!hits.length) missing.push(p);
    for (const hit of hits) if (!found.some((f) => f.osm === hit.osm)) found.push(hit);
  }
  return { found, missing };
}

// Words that name a colour more often than a town ("make the parks green").
const COLOUR_WORDS = new Set(["red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "black", "white", "grey", "gray"]);
// A name followed by one of these is a street or a feature, not a town
// ("king street", "victoria park", "waterloo park").
const FEATURE_WORDS = new Set(["street", "st", "road", "rd", "avenue", "ave", "drive", "dr", "boulevard", "blvd", "way", "lane", "park", "square", "lake", "river", "creek", "trail", "school", "university", "college", "mall", "station", "hospital", "library", "church"]);
const MAJOR_Q = 17; // qrank bucket of well-known places: Toronto, London, Paris
const NEARBY_KM = 100;

/**
 * Places a message seems to name, found by the app alone: runs of words that
 * are exactly a place's name, for a place near `near` or a well-known one.
 * Shorter runs inside a longer match are skipped ("new hamburg" isn't also
 * Hamburg). Meant as hints for the model, which decides what to do with them.
 * @param {string} text
 * @param {object} opts  as for searchPlaces; `near` should be the map centre
 * @returns {Promise<object[]>} place-index entries, in the order named
 */
export async function spotPlaces(text, opts = {}) {
  const words = normalize(text).split(" ").filter(Boolean);
  const taken = new Set();
  const hits = [];
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if ([...Array(n).keys()].some((k) => taken.has(i + k))) continue;
      const run = words.slice(i, i + n).join(" ");
      if (n === 1 && (COLOUR_WORDS.has(run) || run.length < 3)) continue;
      const [hit] = await searchPlaces(run, { ...opts, limit: 1 });
      if (!hit || normalize(hit.name) !== run || FEATURE_WORDS.has(words[i + n])) continue;
      const nearby = opts.near && distanceKm(opts.near, hit.bbox) < NEARBY_KM;
      if (!nearby && hit.q < MAJOR_Q) continue;
      for (let k = 0; k < n; k++) taken.add(i + k);
      if (!hits.some((h) => h.p.osm === hit.osm)) hits.push({ i, p: hit });
    }
  }
  return hits.sort((a, b) => a.i - b.i).map((h) => h.p);
}
