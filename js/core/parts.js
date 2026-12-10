import { boundaryOf } from "./boundaries.js";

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
export const MIN_COVERAGE = 0.5;

export const isBig = (bytes) => bytes >= BIG_BYTES;

/**
 * The place's sets of parts worth offering, fewest parts first: its `sets`
 * covering at least half of it, and its children that are admin areas,
 * grouped by level (when no set is of that level already).
 * @param {object} props  the place's boundary-file properties
 * @param {object[]} [children]  its children's features (for London-style places)
 * @returns {{ key: string, kind: string, ids: string[] }[]}
 */
export function partSets(props, children = []) {
  let sets = [];
  try { sets = JSON.parse(props?.sets || "[]"); } catch {}
  const out = sets
    .filter((s) => s.count >= 2 && (s.coverage ?? 1) >= MIN_COVERAGE)
    .map((s) => ({ key: s.set, kind: s.kind || "part", ids: s.ids }));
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

// ---------- compass sectors ----------

const COMPASS = ["North", "Northeast", "East", "Southeast", "South", "Southwest", "West", "Northwest"];

/**
 * Parts grouped by where they lie from the place's middle (`middle`, else
 * the parts' centre by area): "Central" within a fifth of the farthest part's
 * distance, then eight compass sectors. A sector with fewer than 3 parts
 * joins the next one round with the most parts beside it (the bigger keeps its name).
 * @param {{ osm, name, centre: number[], size: number }[]} parts
 * @param {{ middle?: number[] }} [opts]  [lon, lat]
 * @returns {{ name: string, parts: object[] }[]}  Central first, then North clockwise
 */
export function sectors(parts, { middle } = {}) {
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
  const out = ring.filter((s) => s.parts.length);
  return central.length >= 3 ? [{ name: "Central", parts: central.map((x) => x.p) }, ...out] : out;
}

// ---------- what to offer ----------

// How a feature is read: from the boundary file, or `opts.read` (tests).
const reader = (opts) => opts.read || ((osm) => boundaryOf(osm, opts));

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
 * What to offer for a big place, or null when it has no sets of parts.
 * Choices, coarsest first: each set of up to MAX_LISTED parts, then the
 * bigger sets (their parts read when picked: `parts` null, `ids` given).
 * Where every set is bigger, its sets' smallest grouped into compass
 * sectors around where its map data is (with `opts.bytesFor`), then all
 * its parts at once.
 * @returns {Promise<{ choices: { label: string, sample: string[], parts: object[] | null, ids: string[] }[] } | null>}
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
  const listed = listable(sets);
  const choices = [];
  if (listed.length) {
    for (const s of listed) {
      const parts = await readParts(s.ids, opts);
      if (parts.length >= 2) choices.push({ label: countOf(parts.length, s.kind), sample: sampleNames(parts), parts, ids: s.ids });
    }
    for (const s of sets.filter((x) => !listed.includes(x))) choices.push({ label: countOf(s.ids.length, s.kind), sample: [], parts: null, ids: s.ids });
  } else {
    const s = sets[0];
    const parts = await readParts(s.ids, opts);
    if (parts.length < 2) return null;
    for (const sec of sectors(parts, { middle: opts.bytesFor ? await busiest(parts, opts.bytesFor) : undefined })) {
      choices.push({ label: `${sec.name}: ${countOf(sec.parts.length, s.kind)}`, sample: sampleNames(sec.parts), parts: sec.parts, ids: sec.parts.map((p) => p.osm) });
    }
    choices.push({ label: `All ${countOf(parts.length, s.kind)}`, sample: [], parts, ids: s.ids });
  }
  return choices.length ? { choices } : null;
}
