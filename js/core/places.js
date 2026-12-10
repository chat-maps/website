// Place search over a static index (built by tools/build-places-osm.mjs from
// OpenStreetMap boundaries and places, ranked by Wikidata QRank). No server:
// the index is one prefixshards file (packages/prefixshards) in the chat-maps
// R2 bucket, named by the pointer PLACES (site/places/latest.json, which the
// place index workflow writes). Opening it reads its table of
// contents; then each search is at most one request: for a short query, the
// best 1,000 places under it; otherwise every place under it.
//
// Each place is a line, keyed by its name, tab-separated:
//   osm  name  kind  context  w,s,e,n  qrankBucket  populationBucket
// osm is "r123" for a place with an OSM boundary relation, "w789" for a park,
// ski area or campus drawn as one way, or "n456" for a city or town that OSM
// only has as a point; its box is then approximate. Parks, protected areas,
// ski areas and universities, and parts of places (a city's districts and
// neighbourhoods), have the town they're in first in their context.

import { open } from "../../packages/prefixshards/src/index.js";

/** The pointer to the current place index: { url, source, timestamp }. */
export const PLACES = "https://chat-maps-r2.cldellow.com/site/places/latest.json";

// Index into this list is the "kind" column.
export const KINDS = ["", "country", "dependency", "region", "county", "localadmin", "locality", "megacity", "city", "town", "village", "hamlet",
  "ski_area", "university", "park", "protected_area",
  // Parts of places (tools/place-parts.mjs).
  "district", "neighbourhood", "suburb", "quarter", "borough", "ward"];
const KIND_LABEL = { localadmin: "municipality", locality: "place", megacity: "city", ski_area: "ski area", protected_area: "protected area" };

/** Lowercase, strip accents, and reduce to space-separated words (any script). */
export function normalize(s) {
  return String(s)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Without spaces: "St. Albert", "st albert" and "stalbert" are one name, as
// in the index.
const compact = (s) => s.replace(/ /g, "");

/** A line's key in the index, its name: the index doesn't store it twice. */
export const placeKey = (line) => line.split("\t", 2)[1];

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
  if (compact(name).startsWith(compact(query))) return true;
  if (!query.startsWith(name + " ")) return false;
  const context = normalize(place.context).split(" ");
  // A region or country may be abbreviated: "victoria bc", "portland or".
  const has = (t) => context.some((w) => w.startsWith(t)) || (REGION_ABBR[t]?.split(" ").every((w) => context.includes(w)) ?? false);
  return query.slice(name.length + 1).split(" ").every(has);
}

// Rough distance in km from a point to a place's box (0 inside it).
// The gap between two boxes, in km (0 if they touch or overlap).
function boxDistanceKm([w1, s1, e1, n1], [w2, s2, e2, n2]) {
  const lat = (Math.max(s1, s2) + Math.min(n1, n2)) / 2;
  const dx = Math.max(w1 - e2, 0, w2 - e1) * Math.cos((lat * Math.PI) / 180);
  const dy = Math.max(s1 - n2, 0, s2 - n1);
  return Math.hypot(dx, dy) * 111;
}

function distanceKm([lon, lat], [w, s, e, n]) {
  const dx = Math.max(w - lon, 0, lon - e) * Math.cos((lat * Math.PI) / 180);
  const dy = Math.max(s - lat, 0, lat - n);
  return Math.hypot(dx, dy) * 111;
}

// Rough area in km² of a place's box.
const boxKm2 = ([w, s, e, n]) => (e - w) * 111 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 111;
// A box this big (a state, a province) is far past what the app can map
// (js/core/data.js MAX_TILES): Victoria, Australia is about 460,000 km²,
// Haute-Savoie about 7,800.
const MAPPABLE_KM2 = 20000;
const TOO_BIG = 40; // about a city's lead from being nearby
const BIG = 50; // about a country's lead over a big city

function score(place, query, near) {
  // (+1 for a name the query starts as whole words: of one place's names,
  // "ubc" is UBC Vancouver rather than UBCV.)
  const name = normalize(place.name);
  const typed = compact(query).length;
  let s = place.q * 10 + place.p * 3 + (`${name} `.startsWith(`${query} `) ? 1 : 0);
  // The whole name typed: worth more the longer it is. "paris" is Paris, but
  // "san" is more likely San Francisco than San, Mali.
  if (compact(name) === compact(query)) s += Math.min(120, 30 * (typed - 1));
  // A place too big to map (a country, a state) is rarely what's meant
  // before its whole name is typed.
  else if (boxKm2(place.bbox) > MAPPABLE_KM2) s -= BIG;
  // Nearby places first: up to the gap between a town and a world capital.
  if (near) s += Math.max(0, 90 - 22.5 * Math.log10(1 + distanceKm(near, place.bbox)));
  return s;
}

/**
 * Search places by name, as you type.
 * @param {string} query  e.g. "waterl", "waterloo ontario"
 * @param {object} [opts]
 * @param {number} [opts.limit=8]
 * @param {typeof fetch} [opts.fetch]
 * @param {number[]} [opts.near]  [lon, lat] to favour nearby places, e.g. the map centre
 * @param {string} [opts.index]  URL of the JSON naming the index file
 * @param {{bbox: number[], km: number}} [opts.within]  only places within `km` of this box
 *   (places to add to an area: its neighbours, not namesakes abroad)
 * @returns {Promise<object[]>} best first: { osm ("r123" boundary relation, or "n456" point only), name, kind, context, bbox [w,s,e,n] }
 */
export async function searchPlaces(query, { limit = 8, near, within, fetch: fetchFn = globalThis.fetch, index = PLACES } = {}) {
  const q = normalize(query);
  const c = compact(q);
  if (!c || /^[a-z0-9]$/.test(c)) return []; // wait for a second letter
  // Places whose name starts with the query, or that the query starts with
  // ("waterloo ontario"); for a short query, only the best known of the first.
  const idx = await loadIndex(index, fetchFn);
  if (!idx) return [];
  // "The" may or may not be part of the name: the Hague is "The Hague", the
  // Annex is "Annex" (OSM's names of neighbourhoods mostly go without it).
  const queries = /^the ./.test(q) ? [q, q.slice(4)] : [q];
  const hits = []; // { p, q: the query it matched }
  for (const query of queries) {
    const { records } = await idx.lookup(query);
    for (const r of records) {
      const p = parsePlace(r.text);
      if (matches(p, query)) hits.push({ p, q: query });
    }
  }
  const seen = new Set();
  // Two places of that name about as well known, one too big to map
  // (Victoria, Australia, and Victoria, BC): the one that can be mapped,
  // unless the big one is near.
  const exact = hits.filter((h) => compact(normalize(h.p.name)) === compact(h.q)).map((h) => h.p);
  const big = (p) => boxKm2(p.bbox) > MAPPABLE_KM2;
  const outdone = (p) => big(p) && exact.includes(p) && exact.some((o) => !big(o) && o.q >= p.q - 1);
  return hits
    .map(({ p, q: query }) => ({ p, s: score(p, query, near) - (outdone(p) ? TOO_BIG : 0) }))
    .sort((a, b) => b.s - a.s || (a.p.osm < b.p.osm ? -1 : 1))
    .map((x) => x.p)
    .filter((p) => {
      // OSM sometimes has two relations for one place (e.g. Paris city and
      // département); a place listed under two names (UBCV, UBC Vancouver)
      // shows once, under the better match.
      const k = `${p.name}|${p.context}|${p.bbox}`;
      if (seen.has(k) || seen.has(p.osm)) return false;
      seen.add(k).add(p.osm);
      return true;
    })
    .filter((p) => !within || boxDistanceKm(p.bbox, within.bbox) < within.km)
    .slice(0, limit);
}

// Per fetch function, then per URL (tests read more than one index).
const indexCache = new WeakMap();

function loadIndex(url, fetchFn) {
  if (!indexCache.has(fetchFn)) indexCache.set(fetchFn, new Map());
  const indexes = indexCache.get(fetchFn);
  if (!indexes.has(url)) {
    // (Not from the browser's cache: a new build may be out.)
    const p = Promise.resolve(fetchFn(url, { cache: "no-cache" }))
      .then((res) => {
        if (res.status === 404) return null; // no index: no places
        if (!res.ok) throw new Error(`place index: HTTP ${res.status} for ${url}`);
        return res.json();
      })
      .then((info) => info && open(info.url, { fetch: fetchFn, keyOf: placeKey }));
    p.catch(() => indexes.delete(url));
    indexes.set(url, p);
  }
  return indexes.get(url);
}

/**
 * Look up place names: "Kitchener, Ontario, Canada",
 * else its first part, and a joined name such as "Kitchener-Waterloo" that
 * isn't a place itself becomes one place per word. Entries that are already
 * places pass through.
 * @param {(string|object)[]} names
 * @param {object} [opts]  as for searchPlaces (near, fetch, index)
 * @returns {Promise<{found: object[], missing: string[]}>}
 */
export async function findPlaces(names, opts = {}) {
  const one = async (q) => (await searchPlaces(q, { ...opts, limit: 1 }))[0];
  const find = async (name) => {
    const hit = (await one(name)) || (await one(name.split(",")[0]));
    if (hit) return [hit];
    // Joined names ("Kitchener-Waterloo", "Kitchener and Waterloo"), each
    // looked up; not every word ("Les Portes du Soleil" isn't Les, Portes,
    // Dubai and Soleilhas).
    const parts = name.split(",")[0].split(/\s*(?:[\-–—&+/]|\band\b)\s*/i).map((w) => w.trim()).filter((w) => w.length > 2);
    const hits = parts.length > 1 ? await Promise.all(parts.map(one)) : [];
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

// Lowercase, accents stripped, words and commas only: "Victoria, BC".
const normalizeKeepCommas = (s) => ` ${String(s).split(",").map(normalize).join(" , ")} `;

// Abbreviations for regions and countries, after a place name and a comma.
const REGION_ABBR = Object.fromEntries(
  ("bc british columbia|ab alberta|sk saskatchewan|mb manitoba|on ontario|qc quebec|nb new brunswick|ns nova scotia|pe prince edward island|pei prince edward island|nl newfoundland|yt yukon|nt northwest territories|nu nunavut|" +
    "al alabama|ak alaska|az arizona|ar arkansas|ca california|co colorado|ct connecticut|de delaware|fl florida|ga georgia|hi hawaii|id idaho|il illinois|ia iowa|ks kansas|ky kentucky|la louisiana|me maine|md maryland|ma massachusetts|mi michigan|mn minnesota|ms mississippi|mo missouri|mt montana|ne nebraska|nv nevada|nh new hampshire|nj new jersey|nm new mexico|ny new york|nc north carolina|nd north dakota|oh ohio|ok oklahoma|or oregon|pa pennsylvania|ri rhode island|sc south carolina|sd south dakota|tn tennessee|tx texas|ut utah|vt vermont|va virginia|wa washington|wv west virginia|wi wisconsin|wy wyoming|dc district of columbia|" +
    "uk united kingdom|usa united states|us united states")
    .split("|").map((x) => [x.slice(0, x.indexOf(" ")), x.slice(x.indexOf(" ") + 1)]),
);

// Abbreviations that are words too ("parks in waterloo on the map"): these
// only after a comma ("Waterloo, ON").
const WORDLIKE_ABBR = new Set(["on", "me", "or", "oh", "ok", "hi", "de", "co", "la", "al", "id", "ne", "ma", "pa", "us", "mo", "mi", "ms", "in", "ar", "nu"]);

// Words that name a colour more often than a town ("make the parks green").
const COLOUR_WORDS = new Set(["red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "black", "white", "grey", "gray"]);
// A name followed by one of these is a street or a feature, not a town
// ("king street", "victoria park", "waterloo park").
const FEATURE_WORDS = new Set(["street", "st", "road", "rd", "avenue", "ave", "drive", "dr", "boulevard", "blvd", "way", "lane", "park", "square", "lake", "river", "creek", "trail", "school", "university", "college", "mall", "station", "hospital", "library", "church"]);
const MAJOR_Q = 17; // qrank bucket of well-known places: Toronto, London, Paris
export const NEARBY_KM = 100;
// A name right after these is said as a place ("bus routes in toledo", "ski
// runs at whistler blackcomb"): the best match will do, if it's known enough
// (Toledo, Ohio: 16; Guelph: 15), not a hamlet that happens to share a word
// ("parks in town": Town, Wales, 8).
const PLACE_WORDS = new Set(["in", "at", "near", "around"]);
const SAID_Q = 12;
const DESTINATIONS = new Set(["ski_area", "university", "park", "protected_area"]);

/**
 * Places a message seems to name, found by the app alone: runs of words that
 * are exactly a place's name, for a place near `near` or a well-known one,
 * or one fairly known right after "in" ("bus routes in toledo": the best
 * match, nearer ones first).
 * Shorter runs inside a longer match are skipped ("new hamburg" isn't also
 * Hamburg).
 * @param {string} text
 * @param {object} opts  as for searchPlaces; `near` should be the map centre
 * @returns {Promise<object[]>} place-index entries, in the order named
 */
export async function spotPlaces(text, opts = {}) {
  const words = normalize(text).split(" ").filter(Boolean);
  const taken = new Set();
  const hits = [];
  // A name followed by its region or country ("victoria british columbia",
  // "waterloo, on", "lexington ky"): that place, wherever it is. Abbreviations
  // that are words too ("on", "me") only after a comma.
  const withCommas = normalizeKeepCommas(text);
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    for (let i = 0; i + n < words.length; i++) {
      if ([...Array(n).keys()].some((k) => taken.has(i + k))) continue;
      const run = words.slice(i, i + n).join(" ");
      for (let q = Math.min(3, words.length - i - n); q >= 1; q--) {
        const qual = words.slice(i + n, i + n + q);
        if (qual.some((w, k) => taken.has(i + n + k))) continue;
        const comma = withCommas.includes(` ${run} , ${qual[0]} `);
        const abbr = qual.length === 1 && REGION_ABBR[qual[0]] && (comma || !WORDLIKE_ABBR.has(qual[0]));
        const expanded = abbr ? REGION_ABBR[qual[0]] : qual.join(" ");
        const cands = await searchPlaces(`${run} ${expanded}`, { ...opts, limit: 5 });
        const hit = cands.find((c) => {
          if (normalize(c.name) !== run) return false;
          const ctx = normalize(c.context).split(" ");
          return expanded.split(" ").every((w) => ctx.includes(w));
        });
        if (!hit) continue;
        for (let k = 0; k < n + q; k++) taken.add(i + k);
        if (!hits.some((h) => h.p.osm === hit.osm)) hits.push({ i, p: { ...hit, said: words.slice(i, i + n + q).join(" ") } });
        break;
      }
    }
  }
  // Other places named with one given with its region are near it
  // ("Victoria, BC and Esquimalt").
  if (hits.length) {
    const [w, s, e, n] = hits[0].p.bbox;
    opts = { ...opts, near: [(w + e) / 2, (s + n) / 2] };
  }
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if ([...Array(n).keys()].some((k) => taken.has(i + k))) continue;
      const run = words.slice(i, i + n).join(" ");
      if (n === 1 && (COLOUR_WORDS.has(run) || run.length < 3)) continue;
      // A park, ski area or university said after "add" or "in" may be
      // named by the start of its name ("add oak openings preserve": Oak
      // Openings Preserve Metropark; "add ubc": UBC Vancouver).
      const lead = i > 0 && (PLACE_WORDS.has(words[i - 1]) || words[i - 1] === "add");
      const [hit] = await searchPlaces(run, { ...opts, limit: 1 });
      const named = hit && (normalize(hit.name) === run || (lead && DESTINATIONS.has(hit.kind) && `${normalize(hit.name)} `.startsWith(`${run} `)));
      if (!named || FEATURE_WORDS.has(words[i + n])) continue;
      const nearby = opts.near && distanceKm(opts.near, hit.bbox) < NEARBY_KM;
      const said = i > 0 && PLACE_WORDS.has(words[i - 1]) && hit.q >= SAID_Q;
      if (!nearby && !said && hit.q < MAJOR_Q) continue;
      for (let k = 0; k < n; k++) taken.add(i + k);
      // (By the words said, for the parser to find it in the message.)
      if (!hits.some((h) => h.p.osm === hit.osm)) hits.push({ i, p: normalize(hit.name) === run ? hit : { ...hit, said: run } });
    }
  }
  return hits.sort((a, b) => a.i - b.i).map((h) => h.p);
}
