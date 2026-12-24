// Gaps in a named line: a trail whose pieces are tagged differently in OSM
// (Camas Trail: paths and a track, and between them and at its end asphalt
// stretches tagged highway=service) has holes where those pieces don't match
// the layer's tags. Ways of the same name that join two of its loose ends
// fill them; so do minor ways (service, track, path…) that go on from one,
// its asphalt tail, but not a street that goes on past a trail's end.

const lineOf = (f) => (f?.geometry?.type === "LineString" ? f.geometry.coordinates : null);
const nameOf = (f) => (typeof f?.properties?.name === "string" ? f.properties.name : null);
const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
const pt = (p) => `${p[0]},${p[1]}`;
// Ways that aren't streets: a trail may go on as one of these.
const MINOR = new Set(["service", "track", "path", "footway", "steps", "pedestrian", "cycleway", "bridleway"]);
const minor = (f) => MINOR.has(f.properties.highway);

/**
 * A layer's loose ends: for each name, the ends of its pieces (ways) that
 * meet no other piece of that name. Map name -> Set of "x,y".
 */
export function looseEnds(features) {
  const ends = new Map(); // name -> Map point -> count
  const lines = new Map(); // name -> its lines (gone through once a name, not every feature)
  for (const f of features) {
    const line = lineOf(f), name = nameOf(f);
    if (line && name) { if (!lines.has(name)) lines.set(name, []); lines.get(name).push(line); }
    if (!line || !name || f.properties["@type"] !== "way" || line.length < 2) continue;
    if (!ends.has(name)) ends.set(name, new Map());
    const m = ends.get(name);
    // (Where a piece meets another mid-way, that's no loose end either.)
    for (const p of [line[0], line.at(-1)]) m.set(pt(p), (m.get(pt(p)) || 0) + 1);
  }
  const out = new Map();
  for (const [name, m] of ends) {
    const inner = new Set();
    for (const line of lines.get(name)) for (const p of line.slice(1, -1)) inner.add(pt(p));
    const loose = new Set([...m].filter(([k, n]) => n === 1 && !inner.has(k)).map(([k]) => k));
    if (loose.size >= 2) out.set(name, loose);
  }
  return out;
}

/**
 * The ways among `candidates` (same-named ways of any kind) that fill gaps
 * in `features`: each group of connected candidates of one name that touches
 * two or more of that name's loose ends, or one if every way in it is minor
 * (not a street), whole.
 */
export function gapFillers(features, candidates) {
  const loose = looseEnds(features);
  if (!loose.size) return [];
  const have = new Set(features.map(ref));
  const byName = new Map();
  for (const f of candidates) {
    const name = nameOf(f);
    if (!lineOf(f) || !loose.has(name) || have.has(ref(f)) || f.properties["@type"] !== "way") continue;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(f);
  }
  const out = [];
  for (const [name, ways] of byName) {
    // Groups of ways that share a point.
    const parent = ways.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const at = new Map();
    ways.forEach((f, i) => {
      for (const p of lineOf(f)) {
        const k = pt(p);
        if (at.has(k)) parent[find(i)] = find(at.get(k));
        else at.set(k, i);
      }
    });
    const groups = new Map();
    ways.forEach((f, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(f); });
    const ends = loose.get(name);
    for (const group of groups.values()) {
      const touched = new Set();
      for (const f of group) for (const p of lineOf(f)) if (ends.has(pt(p))) touched.add(pt(p));
      if (touched.size >= 2 || (touched.size === 1 && group.every(minor))) out.push(...group);
    }
  }
  return out;
}
