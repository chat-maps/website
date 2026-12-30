// Place search, by chat-maps/data-places: its searchPlaces over the place
// index it builds from OpenStreetMap (ranked by Wikidata QRank), one static
// file in the chat-maps R2 bucket named by the pointer PLACES. What's here
// is the app's: its ranking for what it can map, describePlace, and finding
// places in a chat message (spotPlaces, findPlaces). normalize is
// data-places': how a query and a name are compared.

import { normalize, searchPlaces as searchIndex, REGION_ABBR } from "../lib/data-places.js";
import { withRangeFetch, rangeFetch } from "./rangefetch.js";
import { CUT } from "./cut.js";

// (Each read at its own address, so they come at once: js/shared/rangefetch.js.)
// From a region's cut (js/shared/cut.js), its index: its pointer names its file from where
// the pointer is.
// (One fetch, as data-places keeps an opened index by it.)
const cutFetches = new WeakMap();
const cutFetch = (f) => cutFetches.get(f) || cutFetches.set(f, (u, init) => f(new URL(u, CUT_PLACES).href, init)).get(f);
const search = (query, { index = CUT_PLACES || PLACES, ...opts } = {}) => searchIndex(query, CUT && index === CUT_PLACES
  ? { ...opts, index, fetch: cutFetch(opts.fetch || rangeFetch) }
  : withRangeFetch({ ...opts, index }));

export { normalize };

/** The pointer to the current index, in this site's bucket. (data-places' own
 *  PLACES names the address the bucket had when that library was built.) */
export const PLACES = "https://files.furfle.com/site/places/latest.json";
const CUT_PLACES = CUT && `${CUT}/places/latest.json`;

const KIND_LABEL = { localadmin: "municipality", locality: "place", megacity: "city", ski_area: "ski area", protected_area: "protected area" };

/** "Kitchener (city) · Ontario, Canada"; found by its local name, "Munich (München, city) · Bavaria, Germany". */
export function describePlace(place) {
  const kind = KIND_LABEL[place.kind] ?? place.kind;
  const notes = [place.matched, kind].filter(Boolean).join(", ");
  return `${place.name}${notes ? ` (${notes})` : ""}${place.context ? ` · ${place.context}` : ""}`;
}

/** Whether a found place is called this (normalised), by its name or the name it was found by. */
const isNamed = (p, run) => normalize(p.name) === run || (p.matched != null && normalize(p.matched) === run);

function distanceKm([lon, lat], [w, s, e, n]) {
  const dx = Math.max(w - lon, 0, lon - e) * Math.cos((lat * Math.PI) / 180);
  const dy = Math.max(s - lat, 0, lat - n);
  return Math.hypot(dx, dy) * 111;
}

// Rough area in km² of a place's box.
const boxKm2 = ([w, s, e, n]) => (e - w) * 111 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 111;
// A box this big (a state, a province) is far past what the app can map
// (js/map/core/data.js MAX_TILES): Victoria, Australia is about 460,000 km²,
// Haute-Savoie about 7,800.
const MAPPABLE_KM2 = 20000;
const TOO_BIG = 40; // about a city's lead from being nearby
const BIG = 50; // about a country's lead over a big city
const big = (p) => boxKm2(p.bbox) > MAPPABLE_KM2;

// The app's own ranking, on data-places' (searchPlaces' adjust): a place too
// big to map (a country, a state) is rarely what's meant before its whole
// name is typed; and of two places of that name about as well known
// (Victoria, Australia, and Victoria, BC), the one that can be mapped, unless
// the big one is near (data-places adds nearness).
function mappable(p, { exact }) {
  if (!exact.includes(p)) return big(p) ? -BIG : 0;
  return big(p) && exact.some((o) => !big(o) && o.q >= p.q - 3) ? -TOO_BIG : 0;
}

// Of places with the name searched for, one near the map (Victoria Park, a
// Kitchener neighbourhood) before a better-known one far away (Victoria Park
// in London, England), unless the far one is famous (Paris, France).
const NEAR_FIRST = 200;
const nearFirst = (near) => (p, ctx) => {
  const close = (o) => distanceKm(near, o.bbox) < NEARBY_KM;
  const first = near && ctx.exact.includes(p) && (close(p) || (p.q >= MAJOR_Q && ctx.exact.some(close)));
  return mappable(p, ctx) + (first ? NEAR_FIRST : 0);
};

/**
 * Search places by name, as you type: data-places' searchPlaces, ranked for
 * what the app can map, and places that would look the same in a list
 * (OSM's two relations for Paris, city and département) shown once.
 * @param {string} query  e.g. "waterl", "waterloo ontario"
 * @param {object} [opts]  as for data-places' searchPlaces: limit (8), near, within, fetch, index
 * @returns {Promise<object[]>} best first: { osm ("r123" boundary relation, or "n456" point only), name, kind, context, bbox [w,s,e,n], matched? }
 */
export async function searchPlaces(query, { limit = 8, index = CUT_PLACES || PLACES, ...opts } = {}) {
  // More than asked for, as some may be merged.
  const adjust = nearFirst(opts.near);
  const found = await search(query, { ...opts, index, limit: limit * 2, adjust });
  // A region's code alone ("bc", "ny"): the region first, not a place called
  // that (Boston College is "BC"), in the list as you type too.
  const code = regionOfCode(query);
  if (code) {
    const [r] = await search(code, { ...opts, index, limit: 1, adjust });
    if (r && isNamed(r, normalize(code))) found.unshift(r);
  }
  return mergeLookalikes(found).slice(0, limit);
}

/**
 * Opens the place index ahead of a search (js/main.js warmUp): its pointer and
 * header, kept by data-places for the searches after. (Opening it comes with a
 * lookup: one small range, for a name that matches nothing.)
 */
export function warmPlaces() {
  search("qqq", { limit: 1 }).catch(() => {});
}

/**
 * Whether a found place was found by a query that stops partway through a word of its
 * name: "Europe" for European Business School, "NYC" for Nyckelviken. (As you type, what's
 * wanted; for within(), not what was asked for: no place called Europe.)
 * Whole words are fine (Yosemite: Yosemite National Park), and so are abbreviations and a
 * name with its region (USA, "waterloo ontario").
 */
export function cutShort(query, place) {
  const words = (s) => normalize(String(s ?? "")).replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const q = words(query).replace(/^the /, "");
  if (!q) return false;
  // (Every name it has goes on past the query mid-word: one that's the query, or has it as
  // whole words, or was found another way, isn't.)
  return [place.name, place.matched].filter(Boolean).map(words).every((w) => w.startsWith(q) && w.length > q.length && w[q.length] !== " ");
}
/** Places that would look the same in a list (name, context and box), once: the first, best, of each. */
export function mergeLookalikes(places) {
  const seen = new Set();
  return places.filter((p) => {
    const k = `${p.name}|${p.context}|${p.bbox}`;
    return !seen.has(k) && seen.add(k);
  });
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

// Abbreviations that are words too ("parks in waterloo on the map"): these
// only after a comma ("Waterloo, ON").
const WORDLIKE_ABBR = new Set(["on", "me", "or", "oh", "ok", "hi", "de", "co", "la", "al", "id", "ne", "ma", "pa", "us", "mo", "mi", "ms", "in", "ar", "nu"]);

/** The region a code alone stands for ("bc": "british columbia"), or null; not codes that are words too ("on"). */
const regionOfCode = (text) => {
  const w = normalize(text);
  return REGION_ABBR[w] && !WORDLIKE_ABBR.has(w) ? REGION_ABBR[w] : null;
};

// Words that name a colour more often than a town ("make the parks green").
const COLOUR_WORDS = new Set(["red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "black", "white", "grey", "gray"]);
// A name followed by one of these is a street or a feature, not a town
// ("king street", "victoria park", "waterloo park").
const FEATURE_WORDS = new Set(["street", "st", "road", "rd", "avenue", "ave", "drive", "dr", "boulevard", "blvd", "way", "lane", "park", "square", "lake", "river", "creek", "trail", "school", "university", "college", "mall", "station", "hospital", "library", "church"]);
// QRank buckets are tenths of a power of ten (data-places' places.js).
const MAJOR_Q = 57; // well-known places, QRank 500,000 and up: Toronto, London, Paris
export const NEARBY_KM = 100;
// A name right after these is said as a place ("bus routes in toledo", "ski
// runs at whistler blackcomb"): the best match will do, if it's known enough
// (Toledo, Ohio, and Guelph: QRank over 100,000), not a hamlet that happens
// to share a word ("parks in town": Town, Wales, under 1,000).
const PLACE_WORDS = new Set(["in", "at", "near", "around"]);
const SAID_Q = 40; // QRank 10,000
export const DESTINATIONS = new Set(["ski_area", "university", "park", "protected_area"]);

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
  // The searches below run one by one, each on what the last found; the index's
  // blocks they read (by how each query starts) are asked for here, all at once,
  // so they wait for one read, not one each ("parks in kitchener": three).
  const qualified = (i, n, q) => {
    const run = words.slice(i, i + n).join(" ");
    const qual = words.slice(i + n, i + n + q);
    const comma = withCommas.includes(` ${run} , ${qual[0]} `);
    const abbr = qual.length === 1 && REGION_ABBR[qual[0]] && (comma || !WORDLIKE_ABBR.has(qual[0]));
    return { run, expanded: abbr ? REGION_ABBR[qual[0]] : qual.join(" ") };
  };
  const ahead = new Set();
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    for (let i = 0; i + n < words.length; i++) {
      for (let q = Math.min(3, words.length - i - n); q >= 1; q--) { const { run, expanded } = qualified(i, n, q); ahead.add(`${run} ${expanded}`); }
    }
  }
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const run = words.slice(i, i + n).join(" ");
      if (!(n === 1 && (COLOUR_WORDS.has(run) || run.length < 3))) ahead.add(run);
    }
  }
  for (const q of ahead) searchPlaces(q, { ...opts, limit: 1 }).catch(() => {});
  for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
    for (let i = 0; i + n < words.length; i++) {
      if ([...Array(n).keys()].some((k) => taken.has(i + k))) continue;
      const run = words.slice(i, i + n).join(" ");
      for (let q = Math.min(3, words.length - i - n); q >= 1; q--) {
        if (words.slice(i + n, i + n + q).some((w, k) => taken.has(i + n + k))) continue;
        const { expanded } = qualified(i, n, q);
        const cands = await searchPlaces(`${run} ${expanded}`, { ...opts, limit: 5 });
        const hit = cands.find((c) => {
          if (!isNamed(c, run)) return false;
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
      // A region's code alone, after "in" ("ski runs in bc"): the region.
      const region = n === 1 && i > 0 && PLACE_WORDS.has(words[i - 1]) && regionOfCode(run);
      if (region) {
        const [r] = await searchPlaces(region, { ...opts, limit: 1 });
        if (r && isNamed(r, normalize(region))) {
          taken.add(i);
          if (!hits.some((h) => h.p.osm === r.osm)) hits.push({ i, p: { ...r, said: run } });
          continue;
        }
      }
      if (n === 1 && (COLOUR_WORDS.has(run) || run.length < 3)) continue;
      // A park, ski area or university said after "add" or "in" may be
      // named by the start of its name ("add oak openings preserve": Oak
      // Openings Preserve Metropark; "add ubc": UBC Vancouver).
      const lead = i > 0 && (PLACE_WORDS.has(words[i - 1]) || words[i - 1] === "add");
      // (By another of its names, one that's well known, and not "the" something: many
      // are just words. "The city" isn't the City of London, nor "in turn" Angren. A short
      // one only after "in": "bars in nyc", but "car wash" isn't Washington.)
      const place = i > 0 && PLACE_WORDS.has(words[i - 1]);
      const byOther = (p) => p.q >= MAJOR_Q && !run.startsWith("the ") && (run.length > 4 || place);
      const hit = (await searchPlaces(run, { ...opts, limit: 5 })).find((p) => !p.other || byOther(p));
      const named = hit && (isNamed(hit, run) || (lead && DESTINATIONS.has(hit.kind) && `${normalize(hit.name)} `.startsWith(`${run} `)));
      if (!named || FEATURE_WORDS.has(words[i + n])) continue;
      const nearby = opts.near && distanceKm(opts.near, hit.bbox) < NEARBY_KM;
      // (A ski area, named in full, however little known: "ski runs at nakiska",
      // a site=piste relation with no QRank, #211.)
      const said = i > 0 && PLACE_WORDS.has(words[i - 1]) && (hit.q >= SAID_Q || (hit.kind === "ski_area" && isNamed(hit, run)));
      if (!nearby && !said && hit.q < MAJOR_Q) continue;
      for (let k = 0; k < n; k++) taken.add(i + k);
      // (By the words said, for the parser to find it in the message.)
      if (!hits.some((h) => h.p.osm === hit.osm)) hits.push({ i, p: normalize(hit.name) === run ? hit : { ...hit, said: run } });
    }
  }
  return hits.sort((a, b) => a.i - b.i).map((h) => h.p);
}
