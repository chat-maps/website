// Maps a user's phrase (+ the LLM's tag guess) to OSM tag filters using a catalog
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
    c._terms = new Set();
    c._termNorms = new Set();
    for (const t of c.terms || []) {
      const toks = tokenize(t);
      toks.forEach((x) => c._terms.add(x));
      c._termNorms.add(toks.join(" "));
    }
    for (const k of Object.keys(c.tags)) keys.add(k);
  }
  return { concepts: raw, keys, byId: new Map(raw.map((c) => [c.id, c])) };
}

const STOP = new Set(["the", "a", "an", "and", "of", "in", "with", "its", "all", "show", "draw", "map", "my", "their", "for", "on", "to"]);

export function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokenize(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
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

// {highway:["motorway","trunk",...], name:"*"} -> "highway=motorway|trunk|primary|… name"
export function formatTags(tags, maxValues = 3) {
  return Object.entries(tags)
    .map(([k, v]) => {
      if (v === "*") return k;
      const vals = Array.isArray(v) ? v : [v];
      const shown = vals.slice(0, maxValues).join("|");
      return `${k}=${shown}${vals.length > maxValues ? "|…" : ""}`;
    })
    .join(" ");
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
  if (norm && norm === c._nameNorm) s += 20;
  else if (norm && c._termNorms.has(norm)) s += 6;
  let matched = 0;
  for (const t of phraseToks) {
    if (c._name.includes(t)) { s += 3; matched++; }
    else if (c._terms.has(t)) { s += 1.5; matched++; }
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
  const toks = tokenize(phrase);
  const guess = typeof guessStr === "string" ? parseTagGuess(guessStr) : guessStr || {};
  const scored = [];
  for (const c of catalog.concepts) {
    const s = scoreConcept(c, toks, guess);
    if (s > 0) scored.push({ c, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return { guess, results: scored.slice(0, limit) };
}

// keys where the model's refinement of a matched preset is usually trustworthy
const REFINE = new Set(["admin_level", "sport", "cuisine", "religion"]);

export function elementTypesFor(tags, geom = []) {
  if (tags.type === "route" || tags.type === "route_master") return "rel";
  if (geom.length && geom.every((g) => g === "relation")) return "rel";
  return "nwr";
}

// Resolve a feature request to a concrete query.
export function resolveFeature(catalog, phrase, guessStr) {
  const { guess, results } = search(catalog, phrase, guessStr);
  const candidates = results.map((r) => r.c.id);
  const top = results[0];

  // Nothing convincing in the catalog, but the model gave plausible tags (known keys): trust it.
  const guessKeysKnown = Object.keys(guess).length && Object.keys(guess).every((k) => catalog.keys.has(k));
  if ((!top || top.s < 4) && guessKeysKnown) {
    return { conceptId: null, conceptName: "Custom tags", tags: guess, types: elementTypesFor(guess), candidates };
  }
  if (!top || top.s < 4) return null;

  const tags = structuredClone(top.c.tags);
  const allMatched = Object.entries(top.c.tags).every(([k, v]) => k in guess && overlap(v, guess[k]));
  if (allMatched) {
    for (const [k, v] of Object.entries(guess)) if (!(k in tags) && REFINE.has(k)) tags[k] = v;
  }
  return { conceptId: top.c.id, conceptName: top.c.name, tags, types: elementTypesFor(tags, top.c.geom), candidates };
}
