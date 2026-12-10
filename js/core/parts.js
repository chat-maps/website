import { boundaryOf } from "./boundaries.js";
import polygonClipping from "../lib/polygon-clipping.js";

// A big place's parts (issue #4): Toronto is 77 MB of map data, read for
// every layer, and a crowded map. When a place is that big, the chat offers
// its parts instead (former cities, wards, neighbourhoods), picked on the
// map. The boundary file (js/core/boundaries.js) has them: each town's
// `sets` of parts (an admin level below it, or the places drawn as areas in
// it), and its `children` (London's boroughs are places themselves). Where a
// place's only sets have too many parts to list (Chicago's 79 community
// areas, Calgary's 269 communities), they're grouped into compass sectors
// around its middle, so there's always a short list to choose from.

/** A place whose map data (its box's tiles, compressed) is at least this much gets the offer. */
export const BIG_BYTES = 60e6;
/** A set with more parts than this is grouped into sectors (if no set has fewer). */
export const MAX_LISTED = 40;
/** A set must cover at least this share of the place (a few scattered neighbourhoods don't). */
export const PREFETCH = 300; // parts at most, read before they're asked for
export const MIN_COVERAGE = 0.5;

export const isBig = (bytes) => bytes >= BIG_BYTES;

/**
 * The place's sets of parts worth offering, fewest parts first: its `sets`
 * covering at least half of it, and its children that are admin areas,
 * grouped by level (when no set is of that level already).
 * @param {object} props  the place's boundary-file properties
 * @param {object[]} [children]  its children's features (for London-style places)
 * Sets from the boundary file (since December 2026) sum up their parts:
 * `summary`, each part's id, name, a point in it and its size, so the
 * offer needs no outline read first.
 * @returns {{ key: string, kind: string, ids: string[], coverage?: number, summary?: { osm, name, centre: number[], size: number }[] }[]}
 */
export function partSets(props, children = []) {
  let sets = [];
  try { sets = JSON.parse(props?.sets || "[]"); } catch {}
  const out = sets
    .filter((s) => s.count >= 2 && (s.coverage ?? 1) >= MIN_COVERAGE)
    .map((s) => ({
      key: s.set, kind: s.kind || "part", ids: s.ids, coverage: s.coverage,
      ...(Array.isArray(s.parts) ? { summary: s.parts.filter((p) => Number.isFinite(p?.lon) && Number.isFinite(p?.lat)).map((p) => ({ osm: p.id, name: p.name_en || p.name, centre: [p.lon, p.lat], size: p.km2 || 0 })) } : {}),
    }));
  const byLevel = new Map();
  for (const f of children) {
    const p = f?.properties || {};
    const lvl = Number(p.admin_level);
    if (!p.osm || !Number.isFinite(lvl) || lvl <= 0) continue;
    if (!byLevel.has(lvl)) byLevel.set(lvl, []);
    byLevel.get(lvl).push(p);
  }
  for (const [lvl, ps] of byLevel) {
    if (ps.length < 2 || out.some((s) => s.key === `L${lvl}`)) continue;
    out.push({ key: `L${lvl}`, kind: mode(ps.map((p) => p.kind || "part")), ids: ps.map((p) => p.osm) });
  }
  return out.sort((a, b) => a.ids.length - b.ids.length || (a.key < b.key ? -1 : 1));
}

function mode(xs) {
  const n = new Map();
  for (const x of xs) n.set(x, (n.get(x) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0][0];
}

/** "5 districts", "1 ward", "269 communities". */
export function countOf(n, kind) {
  const k = String(kind || "part").replace(/_/g, " ");
  if (n === 1) return `1 ${k}`;
  const pl = /[^aeiou]y$/.test(k) ? k.slice(0, -1) + "ies" : /(s|x|ch|sh)$/.test(k) ? k + "es" : k + "s";
  return `${n} ${pl}`;
}

/** The sets with few enough parts to offer as they are. */
export function listable(sets) {
  return sets.filter((s) => s.ids.length <= MAX_LISTED);
}

// ---------- geometry ----------

const rings = (g) => (g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : []);

/** A (Multi)Polygon's box [w, s, e, n]. */
export function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const poly of rings(g)) for (const [x, y] of poly[0] || []) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [w, s, e, n];
}

/**
 * A (Multi)Polygon's centre (of its outer rings' area) and its area, in
 * square degrees of longitude scaled to the latitude (for comparing parts).
 * @returns {{ centre: number[], size: number }}
 */
export function centreOf(g) {
  let a = 0, cx = 0, cy = 0;
  for (const poly of rings(g)) {
    const r = poly[0] || [];
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
      a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
    }
  }
  if (!a) {
    const [w, s, e, n] = boxOf(g);
    return { centre: [(w + e) / 2, (s + n) / 2], size: 0 };
  }
  const centre = [cx / (3 * a), cy / (3 * a)];
  return { centre, size: Math.abs(a / 2) * Math.cos((centre[1] * Math.PI) / 180) };
}

/** The `n` biggest parts' names, for a button: "Etobicoke, North York, Scarborough". */
export function sampleNames(parts, n = 3) {
  return [...parts].sort((a, b) => b.size - a.size).slice(0, n).map((p) => p.name);
}

// ---------- the rest of the place ----------

export const polys = (g) => (g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : []);
export const round5 = (g) => ({ type: g.type, coordinates: JSON.parse(JSON.stringify(g.coordinates, (k, v) => (typeof v === "number" ? Math.round(v * 1e5) / 1e5 : v))) });

// What's left of the place's outline once the parts' are taken away, as a
// (Multi)Polygon, slivers where outlines don't quite meet (under 1% of the
// place each) dropped; null if nothing's left.
function gap(place, parts) {
  const whole = centreOf(place).size;
  if (!whole) return null;
  let left;
  try { left = polygonClipping.difference(polys(place), ...parts.map(polys)); } catch { return null; }
  const kept = left.filter((poly) => centreOf({ type: "Polygon", coordinates: poly }).size >= 0.01 * whole);
  if (!kept.length) return null;
  return round5(kept.length === 1 ? { type: "Polygon", coordinates: kept[0] } : { type: "MultiPolygon", coordinates: kept });
}

/**
 * The part of the place none of the parts cover, as a part of its own,
 * or null when that's under 3% of it. Toronto's former cities leave out
 * the old City of Toronto (downtown, 18%): OSM has no boundary for it.
 * Its id is the place's with ":rest", and `rest` says how to draw it again
 * from the boundary file (restOutline): what a map keeps (js/core/mapdoc.js),
 * so it follows OSM as other places do.
 * @param {{ osm: string, name: string, geometry: object }} place
 * @param {{ osm: string, geometry: object }[]} parts
 */
export function restOf(place, parts) {
  if (!parts.length) return null;
  const geometry = gap(place.geometry, parts.map((p) => p.geometry));
  if (!geometry) return null;
  const c = centreOf(geometry);
  if (c.size < 0.03 * centreOf(place.geometry).size) return null;
  return { osm: `${place.osm}:rest`, name: `Rest of ${place.name}`, geometry, bbox: boxOf(geometry), ...c, rest: { of: place.osm, minus: parts.map((p) => p.osm) } };
}

/**
 * A rest of a place's outline, drawn again from the boundary file as it is
 * now: the place's, less its parts' (those it no longer has, left out).
 * Null when the place can't be read or nothing's left of it.
 * @param {{ of: string, minus: string[] }} rest
 */
export async function restOutline({ of, minus }, opts = {}) {
  const read = reader(opts);
  const [place, ...parts] = await mapLimit([of, ...minus], 24, (osm) => read(osm).catch(() => null));
  if (!/Polygon/.test(place?.geometry?.type || "")) return null;
  return gap(place.geometry, parts.filter((f) => /Polygon/.test(f?.geometry?.type || "")).map((f) => f.geometry));
}

// ---------- downtown (js/core/downtown.js) ----------

export const DOWNTOWN_KM2 = 5;

/** Kilometres between two [lon, lat] points (near enough, over a city). */
export const kmBetween = (a, b) => Math.hypot((b[0] - a[0]) * 111.32 * Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180)), (b[1] - a[1]) * 110.57);

/** Parts nearest the middle first. */
export const nearestFirst = (parts, middle) => parts.map((p) => ({ p, d: kmBetween(middle, p.centre) })).sort((a, b) => a.d - b.d).map((x) => x.p);

/**
 * How big a downtown is, km², by the city's population: 5 for Calgary's
 * 1.3 million (its core, Eau Claire, Chinatown, the East Village and the
 * Beltline), 10.5 for Toronto's or Chicago's 2.7 million (lake to College
 * Street; the Loop and the Near North and South Sides), from 2 to 15.
 */
export const downtownKm2 = (population) => Math.min(15, Math.max(2, (DOWNTOWN_KM2 * (population > 0 ? population : 1.3e6)) / 1.3e6));

/**
 * A city's parts in the order its downtown takes them, and how many it
 * starts with (`n`): nearest the middle first, but a part bigger than the
 * whole downtown last (Toronto's "St Lawrence-East Bayfront-The Islands",
 * 14 km², mostly the islands).
 * @returns {{ parts: object[], n: number, km2: number }}
 */
export function downtownOrder(summary, middle, population) {
  const km2 = downtownKm2(population);
  const near = nearestFirst(summary, middle);
  // ("Bigger than the whole downtown" at least 5 km²: a small city's own
  // downtown, St. Louis's 3.3 km², isn't put off.)
  const big = (p) => (p.size || 0) > Math.max(km2, 5);
  const parts = [...near.filter((p) => !big(p)), ...near.filter(big)];
  return { parts, n: downtownCount(parts, km2), km2 };
}

// A part named as a city's downtown: "Downtown" (Pittsburgh, Portland),
// "Downtown Calgary", "City Centre" (Windsor), "Central Business District"
// (Hamilton), "Centro", "Innenstadt", "Mitte", "Ville-Marie" isn't (a name).
const DOWNTOWN_NAME = /^(?:downtown|city cent(?:re|er)|central business district|cbd|centre-ville|centro|centrum|innenstadt|innere stadt|stadtmitte|mitte|binnenstad)$/;
export const isDowntownName = (name, city = "") => {
  const n = String(name || "").toLowerCase().trim();
  const c = String(city || "").toLowerCase().trim();
  return DOWNTOWN_NAME.test(n) || (!!c && (n === `downtown ${c}` || n === `${c} downtown` || n === `${c} city centre` || n === `${c} city center`));
};

/**
 * A city's downtown from its boundary-file properties: its parts in the
 * order downtown takes them, how many it starts with (`n`) and what they
 * are (`kind`); null when it has no parts to take. A part named as its
 * downtown ("Downtown", "City Centre"; isDowntownName) within 3 km of the
 * label point is the downtown as the city has it: alone to start with,
 * then its nearest neighbours. It may be in a set that covers too little
 * of the city to offer otherwise (Hamilton's districts, 35%). Else the
 * finest set's parts nearest the label point (downtownOrder).
 * @returns {{ parts: object[], n: number, kind: string, named?: object } | null}
 */
export function downtownPlan(props, name = props?.name_en || props?.name) {
  if (!Number.isFinite(props?.label_lon) || !Number.isFinite(props?.label_lat)) return null;
  const middle = [props.label_lon, props.label_lat];
  let raw = [];
  try { raw = JSON.parse(props.sets || "[]"); } catch {}
  const summed = (s) => (Array.isArray(s.parts) ? s.parts : []).filter((p) => Number.isFinite(p?.lon) && Number.isFinite(p?.lat)).map((p) => ({ osm: p.id, name: p.name_en || p.name, centre: [p.lon, p.lat], size: p.km2 || 0 }));
  const named = raw.flatMap((s) => summed(s).filter((p) => isDowntownName(p.name, name) && kmBetween(middle, p.centre) <= 3).map((p) => ({ p, s })))
    .sort((a, b) => kmBetween(middle, a.p.centre) - kmBetween(middle, b.p.centre))[0];
  const finest = partSets(props).filter((s) => s.summary?.length >= 3).at(-1);
  // Where the named one is in the finest set, that set; else its own.
  const set = finest && (!named || finest.ids.includes(named.p.osm)) ? finest : named ? { kind: named.s.kind || "part", summary: summed(named.s) } : null;
  if (!set) return null;
  const { parts, n } = downtownOrder(set.summary, middle, props.population);
  if (!named) return { parts, n, kind: set.kind };
  const own = parts.find((p) => p.osm === named.p.osm) || named.p;
  return { parts: [own, ...parts.filter((p) => p.osm !== own.osm)], n: 1, kind: set.kind, named: own };
}

/**
 * How many of the parts, in order, make the downtown: as many as it takes
 * to cover about `km2`, at least one.
 */
export function downtownCount(sorted, km2 = DOWNTOWN_KM2) {
  let area = 0, n = 0;
  while (n < sorted.length && (n === 0 || area < km2)) area += sorted[n++].size || 0;
  return n;
}

// ---------- compass sectors ----------

const COMPASS = ["North", "Northeast", "East", "Southeast", "South", "Southwest", "West", "Northwest"];

/**
 * Parts grouped by where they lie from the place's middle (`middle`, else
 * the parts' centre by area): "Central" within a fifth of the farthest part's
 * distance, then eight compass sectors. A sector with fewer than 3 parts
 * joins the next one round with the most parts beside it (the bigger keeps its name).
 * A sector of more than `split` parts is split by distance, nearer half
 * and "Far" half (Chicago's South Side and Far South Side). Central's
 * parts come nearest first; the others', as given.
 * @param {{ osm, name, centre: number[], size: number }[]} parts
 * @param {{ middle?: number[], split?: number }} [opts]  [lon, lat]
 * @returns {{ name: string, parts: object[] }[]}  Central first, then North clockwise
 */
export function sectors(parts, { middle, split = 24 } = {}) {
  if (!parts.length) return [];
  let [mx, my] = middle || [0, 0];
  if (!middle) {
    let total = 0;
    for (const p of parts) { const w = p.size || 1e-12; total += w; mx += p.centre[0] * w; my += p.centre[1] * w; }
    mx /= total; my /= total;
  }
  const k = Math.cos((my * Math.PI) / 180);
  const at = parts.map((p) => {
    const dx = (p.centre[0] - mx) * k, dy = p.centre[1] - my;
    return { p, d: Math.hypot(dx, dy), bearing: (Math.atan2(dx, dy) * 180) / Math.PI };
  });
  const far = Math.max(...at.map((x) => x.d));
  const central = at.filter((x) => x.d <= far / 5);
  const ring = COMPASS.map((name) => ({ name, parts: [] }));
  for (const x of central.length >= 3 ? at.filter((x) => !central.includes(x)) : at) {
    ring[Math.round((((x.bearing % 360) + 360) % 360) / 45) % 8].parts.push(x.p);
  }
  // Small sectors join a neighbour, smallest first, until none is left small.
  for (;;) {
    const live = ring.filter((s) => s.parts.length);
    const small = live.filter((s) => s.parts.length < 3).sort((a, b) => a.parts.length - b.parts.length)[0];
    if (!small || live.length <= 1) break;
    const i = ring.indexOf(small);
    // The bigger of the sectors either side; else the nearest with any.
    const beside = [ring[(i + 7) % 8], ring[(i + 1) % 8]].filter((s) => s.parts.length).sort((a, b) => b.parts.length - a.parts.length);
    const into = beside[0] || [2, -2, 3, -3, 4].map((d) => ring[(i + d + 8) % 8]).find((s) => s.parts.length);
    into.parts.push(...small.parts);
    small.parts = [];
  }
  const dist = new Map(at.map((x) => [x.p, x.d]));
  const out = [];
  for (const s of ring.filter((r) => r.parts.length)) {
    if (s.parts.length <= split) { out.push(s); continue; }
    const byDist = [...s.parts].sort((a, b) => dist.get(a) - dist.get(b));
    const half = Math.ceil(byDist.length / 2);
    out.push({ name: s.name, parts: byDist.slice(0, half) }, { name: `Far ${s.name.toLowerCase()}`, parts: byDist.slice(half) });
  }
  return central.length >= 3 ? [{ name: "Central", parts: central.sort((a, b) => a.d - b.d).map((x) => x.p) }, ...out] : out;
}

// ---------- what to offer ----------

// How a feature is read: from the boundary file, or `opts.read` (tests).
export const reader = (opts) => opts.read || ((osm) => boundaryOf(osm, opts));

async function mapLimit(xs, n, fn) {
  const out = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); }
  }));
  return out;
}

/**
 * Parts with their outlines, centres and sizes, from the boundary file (those
 * it hasn't, or not as areas, left out).
 * @returns {Promise<{ osm, name, geometry, bbox, centre, size }[]>}
 */
export async function readParts(ids, opts = {}) {
  const fs = await mapLimit(ids, 24, (osm) => reader(opts)(osm).catch(() => null));
  return fs
    .filter((f) => f && /Polygon/.test(f.geometry?.type || ""))
    .map((f) => ({ osm: f.properties.osm, name: f.properties.name_en || f.properties.name, geometry: f.geometry, bbox: boxOf(f.geometry), ...centreOf(f.geometry) }));
}

/**
 * Where a place's map data is: its parts' centres weighted by their tiles'
 * bytes (a part's share of its box's), [lon, lat]. Calgary's lands
 * downtown, where the parts' centre by area doesn't.
 * @param {(bbox: number[]) => Promise<number>} bytesFor
 */
export async function busiest(parts, bytesFor) {
  const ws = await mapLimit(parts, 24, async (p) => {
    const box = (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1]) * Math.cos((p.centre[1] * Math.PI) / 180);
    return (await bytesFor(p.bbox)) * (box > 0 ? Math.min(1, p.size / box) : 1);
  });
  let t = 0, x = 0, y = 0;
  parts.forEach((p, i) => { t += ws[i]; x += p.centre[0] * ws[i]; y += p.centre[1] * ws[i]; });
  return t > 0 ? [x / t, y / t] : undefined;
}

/**
 * A choice's parts with their outlines (read once; `parts` set), and the
 * rest of the place where the set leaves a gap (`rest` on the choice: the place).
 * @returns {Promise<object[]>}
 */
export function loadChoice(c, opts = {}) {
  c.loading ||= (async () => {
    const parts = await readParts(c.ids, opts);
    const rest = c.rest && /Polygon/.test(c.rest.geometry?.type || "") ? restOf(c.rest, parts) : null;
    if (c.rest && !rest) { // (only slivers left over after all)
      c.label = c.label.replace(/ and the rest$/, "");
      c.sample = c.sample.filter((n) => !n.startsWith("the rest of "));
    }
    c.parts = rest ? [...parts, rest] : parts;
    return c.parts;
  })();
  c.loading.catch(() => { c.loading = null; });
  return c.loading;
}

// From the sets' summaries (no outline read): each set of up to MAX_LISTED
// parts, then the bigger ones; where every set is bigger, compass sectors
// round the place's label point (from OSM: Chicago's is in the Loop).
function fromSummaries(place, sets, props) {
  const choices = fromSummaries1(place, sets, props);
  // Downtown first: the finest set's parts nearest the label point (picked
  // on its own card, js/main.js, where it can be made bigger or smaller).
  const plan = downtownPlan(props, place.name);
  if (plan) {
    const parts = plan.parts.slice(0, plan.n);
    choices.unshift({ label: `Downtown: ${countOf(plan.n, plan.kind)}`, sample: parts.slice(0, 3).map((p) => p.name), parts: null, ids: parts.map((p) => p.osm), summary: parts, downtown: true });
  }
  return choices;
}

function fromSummaries1(place, sets, props) {
  const listed = listable(sets);
  if (listed.length) {
    return sets.map((s) => {
      // A gap of 5% or more: the rest of the place is a part too (Toronto's former cities leave out downtown).
      const gappy = listed.includes(s) && (s.coverage ?? 1) <= 0.95;
      return {
        label: countOf(s.ids.length, s.kind) + (gappy ? " and the rest" : ""),
        sample: listed.includes(s) ? [...sampleNames(s.summary), ...(gappy ? [`the rest of ${place.name}`] : [])] : [],
        parts: null, ids: s.ids, summary: s.summary, rest: gappy ? place : null,
      };
    });
  }
  const s = sets[0];
  const middle = Number.isFinite(props.label_lon) && Number.isFinite(props.label_lat) ? [props.label_lon, props.label_lat] : undefined;
  return [
    ...sectors(s.summary, { middle }).map((sec) => ({
      label: `${sec.name}: ${countOf(sec.parts.length, s.kind)}`,
      // (Central's nearest the middle first: the Loop, not the biggest round it.)
      sample: sec.name === "Central" ? sec.parts.slice(0, 3).map((p) => p.name) : sampleNames(sec.parts),
      parts: null, ids: sec.parts.map((p) => p.osm), summary: sec.parts,
    })),
    { label: `All ${countOf(s.ids.length, s.kind)}`, sample: [], parts: null, ids: s.ids, summary: s.summary },
  ];
}

/**
 * What to offer for a big place, or null when it has no sets of parts:
 * at once, from the place's feature alone, so the offer can show while
 * the parts' outlines are read. Choices, coarsest first: each set of up to
 * MAX_LISTED parts, then the bigger sets (their parts read when picked).
 * `ready` resolves once the listed sets' parts are read (`parts`, `sample`
 * filled in, and a "Rest of X" part added where the set leaves a gap).
 * Where every set is bigger, `choices` starts as just "All N": `ready`
 * puts in front of it the set's smallest grouped into compass sectors,
 * around where its map data is (with `opts.bytesFor`).
 * @returns {Promise<{ choices: { label: string, sample: string[], parts: object[] | null, ids: string[] }[], ready: Promise<void> } | null>}
 */
export async function offerFor(osm, opts = {}) {
  const f = await reader(opts)(osm);
  if (!f) return null;
  let sets = partSets(f.properties);
  // A place whose parts are places themselves (London's boroughs): its children by level.
  let kids = [];
  try { kids = JSON.parse(f.properties.children || "[]"); } catch {}
  // (Only when it has no sets: Chicago's long-gone townships are its children, but its community areas, grouped, are what people know.)
  if (!sets.length && kids.length && kids.length <= 100) {
    const children = (await mapLimit(kids, 24, (k) => reader(opts)(k).catch(() => null))).filter(Boolean);
    sets = partSets(f.properties, children);
  }
  if (!sets.length) return null;
  const place = { osm, name: f.properties.name_en || f.properties.name, geometry: f.geometry };
  if (sets.every((x) => x.summary?.length >= 2)) {
    const choices = fromSummaries(place, sets, f.properties);
    // Outlines read meanwhile, for hovering: the listed sets', then the
    // compass groups' one by one, if there aren't too many (Chicago's 79 are ~0.6 MB).
    const listedNow = choices.filter((c) => c.sample.length && c.ids.length <= MAX_LISTED);
    const ready = Promise.all(listedNow.map((c) => loadChoice(c, opts).catch(() => null))).then(async () => {
      const rest = choices.filter((c) => c.sample.length && !listedNow.includes(c));
      if (rest.reduce((n, c) => n + c.ids.length, 0) > PREFETCH) return;
      for (const c of rest) await loadChoice(c, opts).catch(() => null);
      // ("All": the groups' parts together, read already.)
      const groups = choices.filter((c) => c.sample.length && !c.downtown);
      for (const c of choices) if (!c.parts && !c.sample.length && groups.length && groups.every((g) => g.parts && !g.rest) && c.ids.every((id) => groups.some((g) => g.ids.includes(id)))) c.parts = groups.flatMap((g) => g.parts);
    });
    return { choices, ready };
  }
  // A boundary file without summaries (before December 2026): read the parts to say anything.
  const listed = listable(sets);
  const later = (s) => ({ label: countOf(s.ids.length, s.kind), sample: [], parts: null, ids: s.ids });
  if (listed.length) {
    const choices = sets.map(later);
    const ready = Promise.all(listed.map(async (s, i) => {
      const c = choices[i];
      const parts = await readParts(s.ids, opts);
      const rest = /Polygon/.test(place.geometry?.type || "") ? restOf(place, parts) : null;
      c.parts = rest ? [...parts, rest] : parts;
      c.label = countOf(parts.length, s.kind) + (rest ? " and the rest" : "");
      c.sample = [...sampleNames(parts), ...(rest ? [`the rest of ${place.name}`] : [])];
    })).then(() => {
      // (A set none of whose parts could be read goes.)
      for (let i = choices.length - 1; i >= 0; i--) if (choices[i].parts && choices[i].parts.length < 2) choices.splice(i, 1);
    });
    return { choices, ready };
  }
  const s = sets[0];
  const all = later(s);
  all.label = `All ${all.label}`;
  const choices = [all];
  const ready = (async () => {
    const parts = await readParts(s.ids, opts);
    all.parts = parts;
    if (parts.length < 2) return;
    const middle = opts.bytesFor ? await busiest(parts, opts.bytesFor) : undefined;
    choices.unshift(...sectors(parts, { middle }).map((sec) => ({ label: `${sec.name}: ${countOf(sec.parts.length, s.kind)}`, sample: sampleNames(sec.parts), parts: sec.parts, ids: sec.parts.map((p) => p.osm) })));
  })();
  return { choices, ready };
}

// ---------- an open card: a big place's parts, or a downtown ----------
// Layers asked for while it's open wait for its answer: { ids, suggest },
// `suggest` true (for all of them) or a Set of the ids to suggest places for.

/** The layers waiting, with more asked for. */
export function heldWith(held, ids, suggest) {
  const was = held.suggest === true ? new Set(held.ids) : held.suggest || new Set();
  const now = suggest === true ? new Set(ids) : suggest || new Set();
  return { ids: [...new Set([...held.ids, ...ids])], suggest: new Set([...was, ...now]) };
}

/**
 * What an open card does when something else happens. Left unanswered is
 * no answer: it isn't "all of it", which reads the whole city.
 *   "choices" (other buttons posted in the chat): "stay", still open.
 *   "layers" (asked for, or the area changed): "hold" them while its place
 *     is in the area; "release" when it isn't (the map moved on), and they,
 *     with those waiting, are read for the area as it is now.
 */
export function cardOn(event, { place = null, places = [] } = {}) {
  if (event === "choices") return "stay";
  if (event === "layers") return places.some((p) => p && typeof p === "object" && p.osm === place?.osm) ? "hold" : "release";
  throw new Error(`cardOn: no event "${event}"`);
}
