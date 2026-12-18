// Builds a "goblin" sidecar from a local GOB: one file of records per GOB tile (binary, tools/goblin/recbin.mjs; zstd), for themed.mjs, plus index.json.
// A tagged feature that the basemap's vector tiles carry (by OSM ID, from tools/gob-lite/tileids.mjs)
// keeps only a label point and bbox, to be highlighted from the tiles by ID; anything else keeps its
// geometry, rounded to ~1 m and simplified to ~5 m. So do buildings (the tiles group most of
// theirs, many to a feature under one's ID), but a plain one: that keeps a point inside it, to
// be drawn from the tiles' polygon under it (tools/goblin/tilepoint.mjs). A building's ring whose corners are all right
// angles keeps them as such, its walls to 0.5 m (tools/goblin/square.mjs: its `sq`), and one
// that isn't is only rounded (~1 m). Relations keep their members as IDs.
//   [EXTENT=w,s,e,n] [ONLY=w,s,e,n] [EXTRA=n] node tools/goblin/build.mjs GOB IDS.json|IDS.bin[,IDS2…] OUTDIR
// GOB: a local file, or a URL (the planet's: then ONLY=w,s,e,n, the tiles over that box only,
// and at most EXTRA more tiles read for relations' members). IDS files are taken together.
// A lake in IDS.json's waterFrom (tools/goblin-rs predict-ids: the zoom the tiles' water
// layer has it from) keeps that zoom (wz); from zoom 10 or before, no coarse outline
// either (drawn from the tiles, a dot before), but its area (ca: js/goblin/codec.js areaCode).
// A wood, wetland or stream the tiles have by ID (not a lake's, not a container) keeps no
// coarse outline either (issue #234): drawn from the tiles from 14 (wz 14), a dot before,
// with its area (ca) or a stream its length (cl), as areaCode. DOTS=0: as before.
// Relations whose shapes lack members (EXTRA reached, or members not in the GOB) are
// counted in the stats and listed, biggest first, in OUTDIR/incomplete.json.
// JOBS=n: tiles written by n worker threads (default: one per core, but one when EXTRA is set,
// which caps the tiles read beyond the build's per thread).
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { open, writeFile, mkdir } from 'node:fs/promises';
import { zstdCompressSync, constants } from 'node:zlib';
import { encodeRecords } from './recbin.mjs';
import { readIds } from './idsfile.mjs';
import { openGob, relationGeometry } from '../../js/gob/index.js';
import { allTiles } from '../../js/gob/archive.js';
import { bboxFromBox } from '../../js/gob/mercator.js';
import { pointGeometry, wayGeometry } from '../../js/gob/geometry.js';
import { inArea } from '../../js/core/area.js';
import { fitRing } from './square.mjs';
import { tilePoint } from './tilepoint.mjs';
import { themeOf } from '../../js/goblin/themes.js';
import { areaCode } from '../../js/goblin/codec.js';
import { geometryArea } from '../../js/core/measure.js';

// A worker thread (see pass 2) is handed what the main thread worked out.
const W = isMainThread ? null : workerData;
const TYPES = ['node', 'way', 'relation'];
const [gobPath, idsPath, outDir] = W ? W.args : process.argv.slice(2);
const fh = /^https?:/.test(gobPath) ? null : await open(gobPath);
const gob = fh
  ? await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } }, { tileCacheSize: +(process.env.TILE_CACHE || 64) })
  : await openGob(gobPath, { tileCacheSize: 1024 });
// The tiles' IDs, by type: sorted, in shared memory (for the worker threads), looked up by halving.
const sortedIn = (a) => ({ a, at(x) { let lo = 0, hi = a.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] === x) return m; if (a[m] < x) lo = m + 1; else hi = m - 1; } return -1; }, has(x) { return this.at(x) >= 0; } });
const shared = (n) => new Float64Array(new SharedArrayBuffer(8 * n));
// water: by type, lakes' IDs (sorted) and their zooms (z), from waterFrom (the higher, if two files differ).
let ids, inTiles, water;
if (W) { ids = W.ids; inTiles = W.inTiles.map(sortedIn); water = W.water.map(([a, z]) => ({ ...sortedIn(a), z })); }
else {
  const sets = [new Set(), new Set(), new Set()], wz = [new Map(), new Map(), new Map()];
  for (const f of idsPath.split(',')) {
    ids = await readIds(f);
    ids.node.forEach((x) => sets[0].add(x)); ids.way.forEach((x) => sets[1].add(x)); ids.relation.forEach((x) => sets[2].add(x));
    TYPES.forEach((k, t) => { for (const [id, z] of ids.waterFrom?.[k] || []) wz[t].set(id, Math.max(z, wz[t].get(id) || 0)); });
  }
  ids = { zoom: ids.zoom };
  inTiles = sets.map((set) => { const a = shared(set.size); let i = 0; for (const x of set) a[i++] = x; return sortedIn(a.sort()); });
  water = wz.map((m) => {
    const a = shared(m.size), z = new Uint8Array(new SharedArrayBuffer(m.size));
    let i = 0; for (const id of m.keys()) a[i++] = id;
    a.sort(); a.forEach((id, k) => { z[k] = m.get(id); });
    return { ...sortedIn(a), z };
  });
}
// Tags that say nothing about a feature (geodesk:duplicate and geodesk:orphan: GeoDesk's, on
// untagged nodes, not OpenStreetMap's).
const NOISE = /^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$/;
const clean = (tags) => { const o = {}; let n = 0; for (const k in tags) if (k !== '' && !NOISE.test(k)) { o[k] = tags[k]; n++; } return n ? o : null; };
const isBuilding = (t) => t.building !== undefined || t['building:part'] !== undefined;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const TOL = 4.5e-5; // ~5 m in degrees of latitude
// Zoomed out (below 14), the tiles leave out what would be small at that zoom, so a
// feature drawn from them keeps a coarse outline too: simplified to ~a pixel at zoom
// 11 (~29 m; a pixel at 12 took 9% more, for small lakes a little less angular at 13),
// in ~10 m steps. Under a few pixels across it's a dot instead. OVERVIEW=0: none.
// TOL_O and MIN_O (degrees) to try others.
const OVERVIEW = process.env.OVERVIEW !== '0';
const TOL_O = +(process.env.TOL_O || 2.6e-4), MIN_O = +(process.env.MIN_O || 4e-4);
const r4 = (v) => Math.round(v * 1e4) / 1e4;

function simplify(pts, tol = TOL) {
  const n = pts.length; if (n < 3) return pts;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, L = Math.hypot(dx, dy);
    let best = -1, bd = tol;
    // (A closed ring's ends are one point: then the distance from it.)
    for (let k = a + 1; k < b; k++) { const px = pts[k][0] - ax, py = pts[k][1] - ay, d = L ? Math.abs(px * dy - py * dx) / L : Math.hypot(px, py); if (d > bd) { bd = d; best = k; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out = []; for (let k = 0; k < n; k++) if (keep[k]) out.push(pts[k]);
  return out;
}
const round = (pts) => { const out = []; for (const [x, y] of pts) { const p = [r5(x), r5(y)]; const l = out[out.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p); } return out; };
const lossy = (pts, ring) => { const s = round(simplify(pts)); return ring && s.length < 4 ? round(pts) : s; };
function lossyGeometry(g) {
  switch (g.type) {
    case 'Point': return { type: 'Point', coordinates: g.coordinates.map(r5) };
    case 'MultiPoint': return { type: 'MultiPoint', coordinates: g.coordinates.map((c) => c.map(r5)) };
    case 'LineString': return { type: 'LineString', coordinates: lossy(g.coordinates) };
    case 'MultiLineString': return { type: 'MultiLineString', coordinates: g.coordinates.map((l) => lossy(l)) };
    case 'Polygon': return { type: 'Polygon', coordinates: g.coordinates.map((r) => lossy(r, true)) };
    case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map((r) => lossy(r, true))) };
    case 'GeometryCollection': return { type: 'GeometryCollection', geometries: g.geometries.map(lossyGeometry) };
  }
  return g;
}
// A building's shape: each ring square (tools/goblin/square.mjs) where it fits within
// 1 m, else only rounded (~1 m; not simplified, nor put on the ~2 m grid). A relation's
// ring is tried only if one way makes it (whole: per ring, in order); one that ways make
// together is kept as any other's. -> { g, sq? (one per ring: 0 as any other's, 1 only
// rounded, or the square ring's numbers), n: [square, tried, joined] }
// Any other area's shape (issue #271): the same, but a ring that isn't square is as any
// other's (simplified, on the grid), so a shape with no square ring is as it was.
const areaGeometry = (g, whole) => buildingGeometry(g, whole, false);
function buildingGeometry(g, whole, fine = true) {
  if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') return { g: lossyGeometry(g), n: [0, 0, 0] };
  const sq = [], n = [0, 0, 0];
  let i = 0;
  const ring = (r) => {
    const tried = !whole || whole[i++];
    n[tried ? 1 : 2]++;
    if (!tried) { sq.push(0); return lossy(r, true); }
    const f = fitRing(r);
    if (!f) { if (!fine) { sq.push(0); return lossy(r, true); } sq.push(1); return round(r); }
    sq.push(f.sq); n[0]++;
    return f.ring;
  };
  const out = g.type === 'Polygon' ? { type: 'Polygon', coordinates: g.coordinates.map(ring) } : { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map(ring)) };
  return sq.some((x) => x) ? { g: out, sq, n } : { g: out, n };
}
const keepBuilding = (rec, g, whole) => { const b = buildingGeometry(g, whole); rec.g = b.g; if (b.sq) rec.sq = b.sq; return b.n; };
const keepArea = (rec, g, whole) => { const k = areaGeometry(g, whole); rec.g = k.g; if (k.sq) rec.sq = k.sq; stats.areaSquare += k.n[0]; };
// The coarse outline, or none when it would be a dot anyway.
function overview(g) {
  const [w, s, e, n] = bboxOf(g);
  if (e - w < MIN_O && n - s < MIN_O) {
    // A short line: its ends, for the pieces of a line to meet; an area: a dot.
    if (g.type !== 'LineString') return undefined;
    const c = g.coordinates, a = c[0].map(r5), b = c[c.length - 1].map(r5);
    return a[0] === b[0] && a[1] === b[1] ? undefined : { type: 'LineString', coordinates: [a, b] };
  }
  // (Its ends exact as the kept geometry's (~1 m), so pieces of a line still meet: js/core/gaps.js, joined.js.)
  const line = (pts, ring) => {
    const sp = simplify(pts, TOL_O), o = [];
    sp.forEach(([x, y], i) => { const end = i === 0 || i === sp.length - 1; const p = end ? [r5(x), r5(y)] : [r4(x), r4(y)]; const l = o[o.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) o.push(p); });
    if (!ring || o.length >= 4) return o;
    // A thin area (a strip of park, a parking aisle) is a line at this tolerance: not
    // simplified then, only rounded (~1 m), so it's still drawn as an area.
    const full = round(pts);
    return full.length >= 4 ? full : null;
  };
  const rings = (rs) => { const out = rs.map((r) => line(r, true)); return out[0] ? out.filter(Boolean) : null; };
  switch (g.type) {
    case 'LineString': return { type: 'LineString', coordinates: line(g.coordinates) };
    case 'MultiLineString': return { type: 'MultiLineString', coordinates: g.coordinates.map((l) => line(l)) };
    case 'Polygon': { const r = rings(g.coordinates); return r ? { type: 'Polygon', coordinates: r } : undefined; }
    case 'MultiPolygon': { const ps = g.coordinates.map(rings).filter(Boolean); return ps.length ? { type: 'MultiPolygon', coordinates: ps } : undefined; }
    case 'GeometryCollection': { const gs = g.geometries.map(overview).filter(Boolean); return gs.length ? { type: 'GeometryCollection', geometries: gs } : undefined; }
  }
  return undefined;
}
const allPoints = (g) => g.type === 'Point' ? [g.coordinates] : g.type === 'GeometryCollection' ? g.geometries.flatMap(allPoints) : g.coordinates.flat(g.type === 'MultiPolygon' ? 2 : g.type === 'LineString' || g.type === 'MultiPoint' ? 0 : 1);
function bboxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of allPoints(g)) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return [r5(w), r5(s), r5(e), r5(n)];
}
// A label point: inside an area (the middle of the widest span of the scanline through its middle), on a line.
function labelPoint(g) {
  if (g.type === 'Point') return g.coordinates.map(r5);
  if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    const outer = polys.reduce((a, p) => (p[0].length > a[0].length ? p : a));
    const [, s, , n] = bboxOf({ type: 'Polygon', coordinates: outer });
    const y = (s + n) / 2, xs = [];
    for (const ring of outer) for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
      if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    }
    xs.sort((a, b) => a - b);
    let best = null;
    for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
    if (best) return [r5((best[0] + best[1]) / 2), r5(y)];
  }
  const pts = allPoints(g);
  return pts[Math.floor(pts.length / 2)].map(r5);
}

const only = process.env.ONLY?.split(',').map(Number);
const tips = W ? W.tips : (only ? gob.tilesFor(only).map((t) => t.tip) : [...allTiles(gob.meta.tileIndex, gob.meta.zoomLevels).keys()]).filter((t) => gob.catalog.tiles.get(t)?.size).slice(0, +(process.env.LIMIT || Infinity));
if (!W) {
  console.log(`${tips.length} tiles, ${(tips.reduce((n, t) => n + gob.catalog.tiles.get(t).size, 0) / 1e6).toFixed(1)} MB of GOB`);
  await mkdir(`${outDir}/tiles`, { recursive: true });
}
// Tiles beyond the build's, for relations' members: at most EXTRA (default: any).
const ours = new Set(tips), extra = new Set(), EXTRA = +(process.env.EXTRA || Infinity);
const getTile = (tip) => {
  if (!ours.has(tip) && !extra.has(tip)) { if (extra.size >= EXTRA) return Promise.resolve(null); extra.add(tip); }
  return gob.loadTile(tip).catch(() => null);
};
const relCache = new Map(); // relation id -> lossy geometry (kept relations, assembled once)
// Relations whose shape lacks members: a tile not read (past EXTRA, or the GOB's
// reads failing) or a member not found. Their shapes are drawn as far as they go, and
// their boxes (js/goblin/codec.js) are those shapes', so they say so: in the stats, and
// one by one in OUTDIR/incomplete.json.
const incomplete = new Map(); // relation id -> { id, name, tag, missing (members), clipped (tiles not read), shape (any?), km (across, by the GOB's box) }
const noteIncomplete = (id, tags, bb, res) => {
  if (incomplete.has(id) || (!res.incomplete && !res.clipped)) return;
  const tag = ['route', 'boundary', 'type'].find((k) => tags[k]);
  const km = Math.round(Math.max((bb[2] - bb[0]) * Math.cos(((bb[1] + bb[3]) / 2) * Math.PI / 180), bb[3] - bb[1]) * 111);
  incomplete.set(id, { id, name: tags.name || tags.ref || '', tag: tag ? `${tag}=${tags[tag]}` : '', missing: res.incomplete, clipped: res.clipped, shape: !!res.geometry, km });
};
const stats = { containers: 0, features: 0, inTiles: 0, buildings: 0, kept: 0, points: 0, bytes: 0, relKept: 0, square: 0, squareTried: 0, relSquare: 0, relSquareTried: 0, relJoined: 0, waterOnly: 0, waterLate: 0, dots: 0, areaSquare: 0, routed: 0 };
// A lake the tiles' water layer has from zoom wz (above): waterOnly, from 10 or before; waterLate, 11 to 13.
const fromWater = (rec, t, g) => {
  const k = water[t].at(rec.id);
  if (k < 0) return;
  rec.wz = water[t].z[k];
  if (rec.wz > 10) { stats.waterLate++; return; }
  delete rec.o; stats.waterOnly++;
  if (g) rec.ca = areaCode(geometryArea(g));
};
// Woods, wetlands, streams: dots until zoom 14 (above).
const DOTS = process.env.DOTS !== '0';
const dotKind = (t) => (t.natural === 'wood' || t.natural === 'wetland' || t.landuse === 'forest' ? 'area' : t.waterway === 'stream' ? 'line' : null);
// Metres along a line's points: flat, at each step's mid-latitude (to the bit as tools/goblin-rs's).
const flatLength = (pts) => {
  let m = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = (pts[i][0] - pts[i - 1][0]) * Math.cos(((pts[i][1] + pts[i - 1][1]) / 2) * Math.PI / 180), dy = pts[i][1] - pts[i - 1][1];
    m += Math.sqrt(dx * dx + dy * dy) * 111195;
  }
  return m;
};
const lineMetres = (g) => (g.type === 'LineString' ? flatLength(g.coordinates) : g.type === 'MultiLineString' ? g.coordinates.reduce((m, l) => m + flatLength(l), 0) : 0);
const asDot = (rec, g) => {
  if (!DOTS || !rec.tl || rec.wz !== undefined || !g) return;
  const kind = dotKind(rec.tags);
  if (!kind) return;
  const size = kind === 'area' ? geometryArea(g) : lineMetres(g);
  if (!size) return;
  delete rec.o; rec.wz = 14; stats.dots++;
  if (kind === 'area') rec.ca = areaCode(size); else rec.cl = areaCode(size);
};
const countWay = (n) => { stats.square += n[0]; stats.squareTried += n[1]; };
// Containers. Shops in a mall, swings in a playground, runs in a ski area: the
// things inside an area are found by its outline, so an area with anything
// tagged inside it keeps an outline (~5 m), a building too. First, where every
// tagged point and way is, in a grid of ~100 m cells: in typed arrays, sorted by
// cell (a province has tens of millions; an array apiece would not fit).
const CELL = 1e-3;
const cellKey = (x, y) => Math.floor(x / CELL) * 1e6 + Math.floor(y / CELL);
let np = 0, sx, sy, sk, sc; // (shared with the worker threads)
// A tile's tagged points and ways: [x, y, key] after each other.
async function pointsOf(tip) {
  const tile = await gob.loadTile(tip);
  const out = [];
  for (let i = 0; i < tile.count; i++) {
    const t = tile.type(i);
    if (t === 2 || !tile.tags[i] || !clean(tile.tags[i])) continue;
    const f = tile.feature(i);
    let p;
    if (t === 0) { if (f.x === undefined) continue; p = pointGeometry(f.x, f.y).coordinates.map(r5); }
    else { if (!f.coords || f.coords.length < 2) continue; p = labelPoint(wayGeometry(f)); }
    out.push(p[0], p[1], t * 1e15 + f.id);
  }
  return Float64Array.from(out);
}
// Worker threads: JOBS of them (but one when EXTRA is set), each running this file in
// `mode` and taking the next tile not yet taken; `onMessage` hears what they send.
const JOBS = Math.max(1, +(process.env.JOBS || (process.env.EXTRA ? 1 : availableParallelism())));
const inWorkers = (mode, data, onMessage) => {
  const next = new SharedArrayBuffer(4);
  return Promise.all(Array.from({ length: JOBS }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { mode, args: [gobPath, idsPath, outDir], ids, inTiles: inTiles.map((t) => t.a), water: water.map((t) => [t.a, t.z]), tips, next, ...data } });
    let result;
    w.on('message', (m) => { if (m.result) result = m.result; else onMessage(m); });
    w.on('error', reject);
    w.on('exit', (code) => (code === 0 && result ? resolve(result) : reject(new Error(`worker exited ${code}`))));
  })));
};
const taker = () => { const next = new Int32Array(W.next); return () => Atomics.add(next, 0, 1); };
if (W?.mode === 'points') {
  const take = taker();
  for (let k; (k = take()) < tips.length;) { const a = await pointsOf(tips[k]); parentPort.postMessage({ k, a }, [a.buffer]); }
  parentPort.postMessage({ result: true });
  process.exit(0);
}
if (W) ({ np, sx, sy, sk, sc } = W.grid);
else {
  // Each tile's, in the tiles' order (however many threads read them).
  const parts = new Array(tips.length);
  if (JOBS === 1) for (let k = 0; k < tips.length; k++) parts[k] = await pointsOf(tips[k]);
  else { console.log(`${JOBS} threads`); await inWorkers('points', {}, ({ k, a }) => { parts[k] = a; }); }
  for (const a of parts) np += a.length / 3;
  var px = new Float64Array(np), py = new Float64Array(np), pk = new Float64Array(np);
  let i = 0;
  for (const a of parts) for (let j = 0; j < a.length; j += 3, i++) { px[i] = a[j]; py[i] = a[j + 1]; pk[i] = a[j + 2]; }
  parts.length = 0;
// Sorted by cell; cellStart: cell -> its first point (its last: where the cell changes).
const cells = new Float64Array(np);
for (let i = 0; i < np; i++) cells[i] = cellKey(px[i], py[i]);
const order = new Uint32Array(np).map((_, i) => i).sort((a, b) => cells[a] - cells[b]);
sx = shared(np); sy = shared(np); sk = shared(np); sc = shared(np);
order.forEach((j, i) => { sx[i] = px[j]; sy[i] = py[j]; sk[i] = pk[j]; sc[i] = cells[j]; });
px = py = pk = null;
}
const cellStart = new Map();
for (let i = 0; i < np; i++) if (i === 0 || sc[i] !== sc[i - 1]) cellStart.set(sc[i], i);
if (!W) console.log(`${np} tagged points and ways, ${cellStart.size} cells`);
// Whose contents can be asked for: a named area ("what's in Victoria Park"), or a park or
// playground, whose contents js/plugins/inside lists. An unnamed wood with lakes in it
// needn't keep an outline the tiles have. (CONTAINERS=all: any area.)
const ALL_CONTAINERS = process.env.CONTAINERS === 'all';
const mayContain = (tags) => ALL_CONTAINERS || !!tags.name || tags.leisure === 'park' || tags.leisure === 'playground';
// Anything tagged inside (but on its outline: a building's entrance isn't its contents)?
function isContainer(g, self) {
  if (!/Polygon/.test(g?.type || '')) return false;
  const [w, s, e, n] = bboxOf(g);
  const corners = new Set(allPoints(g).map(([x, y]) => r5(x) + ',' + r5(y)));
  for (let cx = Math.floor(w / CELL); cx <= Math.floor(e / CELL); cx++) for (let cy = Math.floor(s / CELL); cy <= Math.floor(n / CELL); cy++) {
    const c = cx * 1e6 + cy, from = cellStart.get(c);
    if (from === undefined) continue;
    for (let i = from; i < np && sc[i] === c; i++) {
      const x = sx[i], y = sy[i];
      if (sk[i] === self || x < w || x > e || y < s || y > n || corners.has(x + ',' + y)) continue;
      if (inArea([x, y], [g])) return true;
    }
  }
  return false;
}
// A named way in route relations of its own name (the Iron Horse Trail's, unnamed bits
// between its pieces): @route, those relations' IDs ("a;b", in order), for the map to
// join its pieces as one (js/core/joined.js) though they don't touch.
async function routeOf(rec, tile, i) {
  const name = rec.tags.name;
  if (!name) return;
  const ids = [];
  for (const p of tile.parents(i)) {
    let t = tile, j = p.local;
    if (j === undefined) { t = await getTile(p.tip); j = t ? t.exports[p.tex] : -1; }
    if (!t || !(j >= 0)) continue;
    const tags = t.tags[j];
    if (tags?.type === 'route' && tags.name === name && !ids.includes(t.ids[j])) ids.push(t.ids[j]);
  }
  if (!ids.length) return;
  rec.tags['@route'] = ids.sort((a, b) => a - b).join(';');
  stats.routed++;
}
const asContainer = (rec, g, whole) => {
  if (isBuilding(rec.tags)) { const n = keepBuilding(rec, g, whole); if (!whole) countWay(n); } else keepArea(rec, g, whole);
  delete rec.tl; delete rec.o; stats.containers++;
};

// Pass 2, the tiles: each thread takes the next tile not yet taken (`take`) till there are none.
async function writeTiles(take, done) {
const index = [];
for (let k; (k = take()) < tips.length;) {
  const tip = tips[k];
  const tile = await gob.loadTile(tip);
  const info = gob.tileInfoFor(tip);
  const out = [];
  for (let i = 0; i < tile.count; i++) {
    const tags = tile.tags[i] && clean(tile.tags[i]);
    if (!tags) continue;
    const type = tile.type(i), f = tile.feature(i), id = f.id;
    const rec = { t: TYPES[type][0], id, tags };
    if (type === 0) {
      if (f.x === undefined) continue;
      rec.p = pointGeometry(f.x, f.y).coordinates.map(r5);
      rec.tl = inTiles[0].has(id) || undefined;
    } else if (type === 1) {
      if (!f.coords || f.coords.length < 2) continue;
      const g = wayGeometry(f);
      rec.b = bboxOf(g); rec.p = labelPoint(g);
      if (mayContain(tags) && isContainer(g, 1e15 + id)) asContainer(rec, g);
      // A building: the tiles group most of theirs, many to a feature under one's ID,
      // so can't draw one by its ID. A plain one (js/goblin/themes.js) keeps a point
      // inside it, for the map to find its outline in the tiles under (pt: its size,
      // tools/goblin/tilepoint.mjs); any other, or one no point will do for, its shape.
      else if (isBuilding(tags)) {
        stats.buildings++;
        const tp = g.type === 'Polygon' && themeOf(rec) === 1 ? tilePoint(g.coordinates[0], rec.p) : null;
        if (tp) { delete rec.b; rec.p = tp.p; rec.pt = tp.size; stats.points++; }
        else { countWay(keepBuilding(rec, g)); stats.kept++; }
      }
      else if (inTiles[1].has(id)) { rec.tl = true; if (OVERVIEW) rec.o = overview(g); fromWater(rec, 1, g); asDot(rec, g); }
      else { keepArea(rec, g); stats.kept++; }
      await routeOf(rec, tile, i);
    } else {
      // Members as IDs: local members by index, foreign ones through their tile's export table.
      const members = [];
      for (const m of f.members || []) {
        let t = tile, idx = m.local;
        if (idx === undefined) { t = await getTile(m.tip); idx = t ? t.exports[m.tex] : -1; }
        if (t && idx >= 0) members.push([TYPES[t.type(idx)][0], t.ids[idx], m.role || '']);
      }
      rec.m = members;
      const bb = bboxFromBox(f.bounds);
      rec.b = bb.map(r5);
      if (inTiles[2].has(id)) {
        rec.tl = true;
        rec.p = [r5((bb[0] + bb[2]) / 2), r5((bb[1] + bb[3]) / 2)];
        let geometry;
        if (f.area || (OVERVIEW && !isBuilding(tags) && (bb[2] - bb[0] >= MIN_O || bb[3] - bb[1] >= MIN_O))) {
          const res = await relationGeometry(tip, f, getTile);
          geometry = res.geometry;
          noteIncomplete(id, tags, bb, res);
          if (geometry) {
            rec.p = labelPoint(geometry);
            if (mayContain(tags) && isContainer(geometry, 2e15 + id)) asContainer(rec, geometry, res.whole || []);
            else if (OVERVIEW && !isBuilding(tags)) rec.o = overview(geometry);
          }
        }
        if (rec.tl) { fromWater(rec, 2, geometry); asDot(rec, geometry); }
      }
      else {
        if (!relCache.has(id)) {
          const res = await relationGeometry(tip, f, getTile), { geometry } = res;
          noteIncomplete(id, tags, bb, res);
          relCache.set(id, !geometry ? null : isBuilding(tags) ? buildingGeometry(geometry, res.whole || []) : areaGeometry(geometry, res.whole || []));
          stats.relKept++;
        }
        const k = relCache.get(id);
        if (k) { rec.g = k.g; if (k.sq) rec.sq = k.sq; rec.p = labelPoint(k.g); } else rec.p = [r5((bb[0] + bb[2]) / 2), r5((bb[1] + bb[3]) / 2)];
      }
    }
    if (rec.tl) stats.inTiles++;
    stats.features++;
    out.push(rec);
  }
  // (zstd: a step's file for themed.mjs, not served; gzip at 9 took half the build.
  // Level 1: faster than 3, and on these tiles smaller too.)
  // (Its records in binary, tools/goblin/recbin.mjs: JSON was a fifth of themed's time.)
  const gz = zstdCompressSync(encodeRecords(out), { params: { [constants.ZSTD_c_compressionLevel]: 1 } });
  await writeFile(`${outDir}/tiles/${tip}.rec.zst`, gz);
  stats.bytes += gz.length;
  index.push({ k, tip, zoom: info.zoom, bbox: bboxFromBox(info.bounds).map(r5), bytes: gz.length, features: out.length });
  done(gz.length);
}
return { index, stats, incomplete: [...incomplete], extra: [...extra], rels: [...relCache].map(([id, k]) => [id, k?.n]) };
}

if (W) {
  // A worker thread: tiles until there are none, then what it found.
  parentPort.postMessage({ result: await writeTiles(taker(), (bytes) => parentPort.postMessage({ bytes })) });
  process.exit(0);
}
let n = 0, bytes = 0;
const done = (b) => {
  bytes += b;
  if (++n % 50 === 0) console.log(`${n}/${tips.length} tiles, ${(bytes / 1e6).toFixed(0)} MB so far; ${(process.memoryUsage().rss / 1e9).toFixed(1)} GB in use`);
};
let results;
if (JOBS === 1) { let k = 0; results = [await writeTiles(() => k++, done)]; }
else results = await inWorkers('tiles', { grid: { np, sx, sy, sk, sc } }, ({ bytes }) => done(bytes));
// Together: the tiles in order; the stats summed, but relations shaped once each, however many threads did.
const index = results.flatMap((r) => r.index).sort((a, b) => a.k - b.k).map(({ k, ...t }) => t);
for (const r of results) for (const [key, v] of Object.entries(r.stats)) if (r !== results[0]) stats[key] += v; else stats[key] = v;
// (A building relation's rings counted once, however many threads shaped it.)
const rels = new Map(results.flatMap((r) => r.rels));
stats.relKept = rels.size;
for (const n of rels.values()) if (n) { stats.relSquare += n[0]; stats.relSquareTried += n[1]; stats.relJoined += n[2]; }
for (const r of results) for (const [id, v] of r.incomplete) incomplete.set(id, v);
for (const r of results) for (const t of r.extra) extra.add(t);
await writeFile(`${outDir}/index.json`, JSON.stringify({
  format: 'goblin-0', tileExt: 'rec.zst', source: { guid: gob.info.guid, revision: gob.info.revision, timestamp: gob.info.timestamp },
  tileIds: { zoom: ids.zoom, scheme: 'openmaptiles: osm id * 10 + (1 node, 2 way, 3 relation, 0 merged way)' },
  // What the extract holds (EXTENT=w,s,e,n, the box it was cut to): queries elsewhere go to the GOB.
  ...(process.env.EXTENT ? { extent: process.env.EXTENT.split(',').map(Number) } : {}),
  tiles: index,
}));
const worst = [...incomplete.values()].sort((a, b) => b.km - a.km || a.id - b.id);
await writeFile(`${outDir}/incomplete.json`, JSON.stringify(worst, null, 1));
console.log(JSON.stringify({ ...stats, extraTiles: extra.size, relIncomplete: incomplete.size, relNoShape: worst.filter((r) => !r.shape).length }));
if (worst.length) {
  console.log(`${worst.length} relations lack members${extra.size >= EXTRA ? ` (EXTRA=${EXTRA} tiles reached)` : ''}; the biggest (all in ${outDir}/incomplete.json):`);
  for (const r of worst.slice(0, 10)) console.log(`  relation/${r.id} ${r.name} (${r.tag}), ${r.km} km across: ${[r.clipped && 'tiles not read', r.missing && `${r.missing} members missing`, !r.shape && 'no shape'].filter(Boolean).join(', ')}`);
}
