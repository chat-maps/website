// Place search over the static index in data/places/ (built by
// tools/build-places.mjs from Overture divisions that came from OpenStreetMap,
// ranked by Wikidata QRank). No server: each search fetches one small shard.
//
// Shard format: one place per line, tab-separated:
//   osmRelationId  name  altNames(|-separated)  kind  context  w,s,e,n  qrankBucket  populationBucket
// A place is listed in the shard of every word of each of its names, keyed by
// the word's first two letters (see shardKey).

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

/** The shard a word lives in: its first two letters (a-z0-9), else its first character's code point. */
export function shardKey(word) {
  if (!word) return null;
  if (/^[a-z0-9]/.test(word)) return /^[a-z0-9]{2}/.test(word) ? word.slice(0, 2) : word[0];
  return "u" + word.codePointAt(0).toString(16);
}

export function parsePlace(line) {
  const [id, name, alts, kind, context, bbox, q, p] = line.split("\t");
  return {
    id: Number(id),
    name,
    alts: alts ? alts.split("|") : [],
    kind: KINDS[Number(kind)] || "",
    context,
    bbox: bbox.split(",").map(Number),
    q: Number(q),
    p: Number(p),
  };
}

/** "Kitchener (city) · Region of Waterloo, Ontario, Canada" */
export function describePlace(place) {
  const kind = KIND_LABEL[place.kind] ?? place.kind;
  return `${place.name}${kind ? ` (${kind})` : ""}${place.context ? ` · ${place.context}` : ""}`;
}

const words = (s) => normalize(s).split(" ").filter(Boolean);

function score(place, tokens, query) {
  const names = [place.name, ...place.alts];
  const nameWords = names.flatMap(words);
  const contextWords = words(place.context);
  // Every query word must start a word of the place's names or its context,
  // and the first must start a name word (that's what the shard holds).
  if (!nameWords.some((w) => w.startsWith(tokens[0]))) return -1;
  for (const t of tokens) if (!nameWords.some((w) => w.startsWith(t)) && !contextWords.some((w) => w.startsWith(t))) return -1;

  let s = place.q * 10 + place.p * 3;
  const norms = names.map(normalize);
  if (norms.includes(query)) s += 120; // exact name or alternate name
  else if (norms.some((n) => n.startsWith(query))) s += 60;
  if (tokens.every((t) => nameWords.some((w) => w.startsWith(t)))) s += 20;
  return s;
}

/**
 * Search places by name, as you type.
 * @param {string} query  e.g. "waterl", "waterloo ontario", "nyc"
 * @param {object} [opts]
 * @param {number} [opts.limit=8]
 * @param {(url: string) => Promise<Response>} [opts.fetch]
 * @param {string} [opts.base]  URL of the index folder
 * @returns {Promise<object[]>} best first: { id (OSM relation), name, alts, kind, context, bbox [w,s,e,n] }
 */
export async function searchPlaces(query, { limit = 8, fetch: fetchFn = globalThis.fetch, base = "data/places/" } = {}) {
  const q = normalize(query);
  const tokens = q.split(" ").filter(Boolean);
  if (!tokens.length || (/^[a-z0-9]$/.test(tokens[0]) && tokens.length === 1)) return [];
  const key = shardKey(tokens[0]);
  const places = await loadShard(key, fetchFn, base);
  return places
    .map((p) => ({ p, s: score(p, tokens, q) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.p.id - b.p.id)
    .slice(0, limit)
    .map((x) => x.p);
}

const shardCache = new Map();

function loadShard(key, fetchFn, base) {
  const k = base + key;
  if (!shardCache.has(k)) {
    const p = fetchFn(`${base}${encodeURIComponent(key)}.tsv`)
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
