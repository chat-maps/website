// Maps a user's phrase (+ an optional tag guess) to OSM tag filters using a catalog
// built from iD presets plus curated map concepts. Pure functions; no DOM.

export async function loadCatalog(url = "data/catalog.json") {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`catalog: HTTP ${res.status}`);
  return prepareCatalog(await res.json());
}

export function prepareCatalog(raw) {
  const keys = new Set();
  for (const c of raw) {
    c._name = tokenize(c.name);
    c._nameNorm = c._name.join(" ");
    c._terms = new Set(); // one-word terms ("vet")
    c._termWords = new Set(); // words of longer terms ("animal hospital"): weak evidence alone
    c._termNorms = new Set();
    for (const t of c.terms || []) {
      const toks = tokenize(t);
      toks.forEach((x) => (toks.length === 1 ? c._terms : c._termWords).add(x));
      c._termNorms.add(toks.join(" "));
    }
    // Words this concept takes from a preset with that name (curated "over").
    c._over = new Set((c.over || []).map((t) => tokenize(t).join(" ")));
    for (const k of Object.keys(c.tags)) keys.add(k);
  }
  // Every word of a name or term: a word here is spelt right (no misspelling guesses).
  const words = new Set(raw.flatMap((c) => [...c._name, ...c._terms, ...c._termWords]));
  return { concepts: raw, keys, words, byId: new Map(raw.map((c) => [c.id, c])) };
}

const STOP = new Set(["the", "a", "an", "and", "of", "in", "with", "its", "all", "show", "draw", "map", "my", "their", "for", "on", "to"]);

export function stem(w) {
  w = w.replace(/tre(s?)$/, "ter$1"); // British spelling: theatre, centre, metre
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokenize(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ") // any script, so non-English words count as unmatched rather than vanishing
    .split(" ")
    .filter((w) => w && !STOP.has(w))
    .map(stem);
}

// "boundary=administrative admin_level=8 route=bus|tram" -> {boundary:"administrative", admin_level:"8", route:["bus","tram"]}
// A "|" piece that is itself key=value starts a new tag: "route=a|type=b" -> {route:"a", type:"b"}.
export function parseTagGuess(str) {
  const tags = {};
  if (!str) return tags;
  const add = (k, v) => {
    const cur = tags[k];
    if (cur === undefined) tags[k] = v;
    else tags[k] = [...new Set([].concat(cur, v))];
  };
  const parts = String(str).replace(/["'`\[\]]/g, " ").split(/[\s,;&]+/);
  for (const p of parts) {
    let key = null;
    for (const piece of p.split("|")) {
      const m = piece.match(/^([a-z0-9_:]+)=(.*)$/i);
      if (m) key = m[1].toLowerCase();
      const v = (m ? m[2] : piece).trim();
      if (key && v) add(key, v);
    }
  }
  return tags;
}

// A left-out pattern in a few words: {highway:"footway", name:null} -> "unnamed
// footway"; {footway:["sidewalk","crossing"]} -> ["sidewalk", "crossing"].
function describePattern(p) {
  // "sports_centre|sports_hall without swimming"
  const lacks = Object.entries(p).find(([, v]) => typeof v === "string" && v.startsWith("!~"));
  if (lacks) return `${Object.entries(p).filter(([k]) => k !== lacks[0]).map(([, v]) => [].concat(v ?? []).join("|")).join(" ")} without ${lacks[1].slice(2)}`.trim();
  const absent = Object.keys(p).filter((k) => p[k] === null);
  const vals = Object.values(p).filter((v) => v !== null).flat();
  if (!absent.length) return Object.keys(p).length === 1 ? vals : Object.entries(p).map(([k, v]) => (k === "highway" ? v : `${k}=${[].concat(v).join("|")}`)).join(" ");
  if (!vals.length) return absent.map((k) => (k === "name" ? "unnamed" : `no ${k}`)).join(" ");
  return absent.length === 1 && absent[0] === "name" ? `unnamed ${vals.join("|")}` : `${vals.join("|")} without ${absent.join(", ")}`;
}

// {highway:["motorway","trunk",...], name:"*"} -> "highway=motorway|trunk|primary|… name";
// with `not` ([{footway:["sidewalk","crossing"]}, {highway:"footway", name:null}]),
// "… not sidewalk|crossing|unnamed footway".
export function formatTags(tags, maxValues = 3, not = null, also = null) {
  // Other patterns it takes in too: "shop=supermarket|… or amenity=marketplace".
  if (also?.length) return [formatTags(tags, maxValues, not), ...also.map((p) => formatTags(p, maxValues))].join(" or ");
  // A tag that's that value or none ({water: "!lake"} left out): "natural=water water=lake|none".
  const only = (not || []).filter((p) => { const e = Object.entries(p); return e.length === 1 && typeof e[0][1] === "string" && /^![^~]/.test(e[0][1]) && !(e[0][0] in tags); });
  if (only.length) return formatTags({ ...tags, ...Object.fromEntries(only.map((p) => Object.entries(p)[0]).map(([k, v]) => [k, [v.slice(1), "none"]])) }, maxValues, not.filter((p) => !only.includes(p)));
  // "unnamed" first, then plain values ("sidewalk|crossing"), then patterns in words.
  const described = (not || []).map(describePattern);
  const words = described.filter((d) => !Array.isArray(d));
  const left = [...new Set([...words.filter((d) => !d.includes(" ")), ...described.filter(Array.isArray).flat(), ...words.filter((d) => d.includes(" "))])];
  const but = left.length ? ` not ${left.slice(0, maxValues).join("|")}${left.length > maxValues ? "|…" : ""}` : "";
  return Object.entries(tags)
    .map(([k, v]) => {
      if (v === "*") return k;
      const vals = Array.isArray(v) ? v : [v];
      const shown = vals.slice(0, maxValues).join("|");
      return `${k}=${shown}${vals.length > maxValues ? "|…" : ""}`;
    })
    .join(" ") + but;
}

const asSet = (v) => new Set(Array.isArray(v) ? v : [v]);

function overlap(a, b) {
  if (a === "*" || b === "*") return true;
  const sa = asSet(a);
  for (const x of asSet(b)) if (sa.has(x)) return true;
  return false;
}

export function scoreConcept(c, phraseToks, guess) {
  let s = 0;
  const norm = phraseToks.join(" ");
  if (norm && (norm === c._nameNorm || c._over?.has(norm))) s += 20; // its name, or one it takes over
  else if (norm && c._termNorms.has(norm)) s += 6;
  let matched = 0;
  for (const t of phraseToks) {
    if (c._name.includes(t)) { s += 3; matched++; }
    else if (c._terms.has(t)) { s += 1.5; matched++; }
    else if (c._termWords.has(t)) s += 0.5;
  }
  if (phraseToks.length) s += (matched / phraseToks.length) * 4;

  const gk = Object.keys(guess);
  if (gk.length) {
    let all = true;
    for (const [k, v] of Object.entries(c.tags)) {
      if (k in guess) {
        if (v === "*") s += 1;
        else if (overlap(v, guess[k])) s += 4;
        else { s -= 3; all = false; }
      } else {
        s -= 2;
        all = false;
      }
    }
    if (all) s += 3;
    if (all && Object.keys(c.tags).length === gk.length) s += 6; // exact tag match
    for (const k of gk) if (!(k in c.tags)) s -= 0.5;
  }
  if (c.prio) s += 2;
  return s;
}

export function search(catalog, phrase, guessStr, limit = 6) {
  // Numbers ("bus route 7") pick one feature, not a concept.
  const toks = tokenize(phrase).filter((w) => !/^\d+$/.test(w));
  const guess = typeof guessStr === "string" ? parseTagGuess(guessStr) : guessStr || {};
  const scored = [];
  for (const c of catalog.concepts) {
    const s = scoreConcept(c, toks, guess);
    if (s > 0) scored.push({ c, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return { guess, results: scored.slice(0, limit) };
}

// keys where a tag guess's refinement of a matched preset is usually trustworthy
// (ref: one route of many, "bus route 7"; a faith: "catholic churches")
const REFINE = new Set(["admin_level", "sport", "cuisine", "religion", "denomination", "ref"]);

export function elementTypesFor(tags, geom = []) {
  if (tags.type === "route" || tags.type === "route_master") return "rel";
  if (geom.length && geom.every((g) => g === "relation")) return "rel";
  return "nwr";
}

// Resolve a feature request to a concrete query. `match` says whether the
// choice is a confident one (see assessMatch).
export function resolveFeature(catalog, phrase, guessStr, conceptId = null) {
  const { guess, results } = search(catalog, phrase, guessStr);
  const candidates = results.map((r) => r.c.id);
  // A concept the parser chose ("all swimming pools": every pool, not the public ones).
  const chosen = conceptId && catalog.byId.get(conceptId);
  if (chosen) return { conceptId: chosen.id, conceptName: chosen.name, tags: structuredClone(chosen.tags), ...(chosen.not ? { not: structuredClone(chosen.not) } : {}), ...(chosen.also ? { also: structuredClone(chosen.also) } : {}), types: elementTypesFor(chosen.tags, chosen.geom), candidates: [chosen.id, ...candidates.filter((id) => id !== chosen.id)], match: { sure: true, reasons: [] } };
  const top = results[0];

  // Nothing convincing in the catalog, but the guess is plausible tags (known keys): trust it.
  const guessKeysKnown = Object.keys(guess).length && Object.keys(guess).every((k) => catalog.keys.has(k));
  if ((!top || top.s < 4) && guessKeysKnown) {
    const match = { sure: false, reasons: ["no catalog concept fits, so this uses the tags as given"] };
    return { conceptId: null, conceptName: "Custom tags", tags: guess, types: elementTypesFor(guess), candidates, match };
  }
  if (!top || top.s < 4) return null;

  const tags = structuredClone(top.c.tags);
  const allMatched = Object.entries(top.c.tags).every(([k, v]) => k in guess && overlap(v, guess[k]));
  if (allMatched) {
    for (const [k, v] of Object.entries(guess)) if (!(k in tags) && REFINE.has(k)) tags[k] = v;
  }
  const match = assessMatch(phrase, guess, results, tags);
  return { conceptId: top.c.id, conceptName: top.c.name, tags, ...(top.c.not ? { not: structuredClone(top.c.not) } : {}), ...(top.c.also ? { also: structuredClone(top.c.also) } : {}), types: elementTypesFor(tags, top.c.geom), candidates, match };
}

// Words that say what kind of drawing is wanted, not what to draw: they
// needn't match a concept.
export const GENERIC = new Set(["boundary", "border", "line", "area", "zone", "region", "feature", "layer", "location", "place", "spot", "network", "system", "local", "major", "main", "nearby"].map(stem));

// Single words that name a concept but in a message mostly mean something else.
// Words that start a request rather than name a thing ("take off the bus routes").
const VERBS = new Set(["take", "off", "turn", "get", "put", "make", "add", "remove", "hide", "give", "see", "want", "need", "like", "can", "please", "what", "about", "where"].map(stem));

const NOT_THINGS = new Set(["red", "orange", "yellow", "green", "blue", "purple", "pink", "brown", "black", "white", "grey", "gray", "plot", "map"].map(stem));

/**
 * The things a message seems to name, found by the app alone: runs of words
 * that are exactly a concept's name or one of its terms ("bus routes",
 * "grocery stores"). A single word counts only as a concept's own name.
 * Used by the parser (js/map/core/parse.js).
 * @returns {{i: number, n: number, words: string, concept: object}[]} in the order named; i and n: which words (split as here)
 */
export function spotThings(catalog, text) {
  const words = String(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const taken = new Set();
  const hits = [];
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if ([...Array(n).keys()].some((k) => taken.has(i + k))) continue;
      const toks = tokenize(words.slice(i, i + n).join(" "));
      // Runs that start or end with a stop word ("the parks") are found as the shorter run.
      if (!toks.length || !tokenize(words[i]).length || !tokenize(words[i + n - 1]).length) continue;
      const norm = toks.join(" ");
      // A curated concept can take a preset's name ("neighbourhoods": the
      // boundaries, not iD's neighbourhood points).
      let c = catalog.concepts.find((c) => c._over?.has(norm)) || catalog.concepts.find((c) => c._nameNorm === norm);
      // Not a term that starts like a request ("take off" is a ski-jump term).
      if (!c && toks.length > 1 && !(VERBS.has(toks[0]) && !["off", "can", "like"].includes(toks[0]))) c = catalog.concepts.find((c) => c._termNorms.has(norm));
      if (!c && toks.length === n && n > 1 && !toks.some((t) => NOT_THINGS.has(t) || GENERIC.has(t) || VERBS.has(t))) {
        // Every word is one of a single concept's words: "movie theatres" → Cinema (movie, theater).
        const all = catalog.concepts.filter((c) => toks.every((t) => c._name.includes(t) || c._terms.has(t)));
        if (all.length === 1) c = all[0];
      }
      if (!c || (toks.length === 1 && (NOT_THINGS.has(norm) || GENERIC.has(norm)))) continue;
      for (let k = 0; k < n; k++) taken.add(i + k);
      hits.push({ i, n, words: words.slice(i, i + n).join(" "), concept: c }); // (twice, too: "catholic churches and anglican churches")
    }
  }
  return hits.sort((a, b) => a.i - b.i);
}

// Tags a guess often carries that don't change what's selected.
const NOISE_TAGS = { type: ["multipolygon", "boundary"], area: ["yes"], name: ["*"] };

function conceptWords(c) {
  const words = new Set([...c._name, ...c._terms, ...c._termWords]);
  for (const [k, v] of Object.entries(c.tags)) {
    for (const x of [k, ...[].concat(v)]) tokenize(String(x).replace(/_/g, " ")).forEach((w) => words.add(w));
  }
  return words;
}

/**
 * How trustworthy is the top match? The phrase and the tag guess are
 * two independent opinions. Unsure when a meaningful word of the phrase
 * matched nothing in the chosen concept and the guess doesn't back the choice
 * up either, or when the runner-up scored almost as well.
 * Returns { sure, reasons[] }, reasons in plain words.
 */
export function assessMatch(phrase, guess, results, tags) {
  const reasons = [];
  const top = results[0];
  if (!top) return { sure: false, reasons: ["nothing in the catalog matched"] };

  const contradicted = [];
  const ignored = [];
  for (const [k, v] of Object.entries(guess)) {
    if (NOISE_TAGS[k] && [].concat(v).every((x) => NOISE_TAGS[k].includes(x) || NOISE_TAGS[k].includes("*"))) continue;
    if (!(k in tags)) ignored.push(formatTags({ [k]: v }));
    else if (!overlap(tags[k], v)) contradicted.push(formatTags({ [k]: v }));
  }
  const guessAgrees =
    !contradicted.length && !ignored.length && Object.entries(top.c.tags).every(([k, v]) => k in guess && overlap(v, guess[k]));

  const words = conceptWords(top.c);
  const unmatched = [...new Set(tokenize(phrase))].filter((w) => !GENERIC.has(w) && !words.has(w) && !/^\d+$/.test(w));
  if (unmatched.length && !guessAgrees) {
    reasons.push(`${unmatched.map((w) => `"${w}"`).join(", ")} didn't match anything in ${top.c.name}`);
    if (contradicted.length) reasons.push(`the tags given were ${contradicted.join(" ")}, which this contradicts`);
    if (ignored.length) reasons.push(`the tags given also had ${ignored.join(" ")}, which this ignores`);
  }

  const second = results[1];
  if (second && top.s - second.s < 1.5 && JSON.stringify(second.c.tags) !== JSON.stringify(top.c.tags)) {
    reasons.push(`${second.c.name} was almost as good a match`);
  }
  return { sure: reasons.length === 0, reasons };
}
