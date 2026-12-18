// Sizes a sidecar under the "tile-aware" rule: a tagged way or relation whose OSM ID is in the
// vector tiles (tileids.mjs output) keeps only a label point and bbox; anything else keeps its
// geometry (~1 m, simplified to ~5 m), with its untagged member ways. Relations keep their member
// lists either way, nodes keep their point. Reports the size and which classes of kept geometry cost most.
//   node tools/gob-lite/tilerule.mjs LOCAL.gob IDS.json
// Buildings are always point + bbox: the tiles draw every building, merged into blobs at z14.
import { deflateRawSync } from 'node:zlib';
import { open, stat } from 'node:fs/promises';
import { openGob } from '../../js/gob/index.js';
import { allTiles } from '../../js/gob/archive.js';
import { readIds } from '../goblin/idsfile.mjs';

const [gobPath, idsPath] = process.argv.slice(2);
const fh = await open(gobPath);
const gob = await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } });
const ids = await readIds(idsPath);
const inTiles = [new Set(ids.node), new Set(ids.way), new Set(ids.relation)];
const codes = new Map(gob.meta.strings.map((s, i) => [s, i]));
const tips = [...allTiles(gob.meta.tileIndex, gob.meta.zoomLevels).keys()].filter(t => gob.catalog.tiles.get(t)?.size);

class W { constructor() { this.a = []; } v(n) { n = Math.floor(n); while (n >= 128) { this.a.push((n % 128) | 128); n = Math.floor(n / 128); } this.a.push(n); }
  s(n) { this.v(n < 0 ? -2 * n - 1 : 2 * n); } str(x) { const b = Buffer.from(x); this.v(b.length); for (const c of b) this.a.push(c); } }
const NOISE = /^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|canvec:.*|geobase:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$/;
function simplify(c, tol) {
  const n = c.length / 2; if (n < 3) return c;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1; const stack = [[0, n - 1]];
  while (stack.length) { const [a, b] = stack.pop(); const ax = c[2 * a], ay = c[2 * a + 1], dx = c[2 * b] - ax, dy = c[2 * b + 1] - ay, L = Math.hypot(dx, dy) || 1;
    let best = -1, bd = tol; for (let k = a + 1; k < b; k++) { const d = Math.abs((c[2 * k] - ax) * dy - (c[2 * k + 1] - ay) * dx) / L; if (d > bd) { bd = d; best = k; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); } }
  const out = []; for (let k = 0; k < n; k++) if (keep[k]) out.push(c[2 * k], c[2 * k + 1]); return out;
}
const CLASS_KEYS = ['building', 'building:part', 'highway', 'barrier', 'power', 'railway', 'waterway', 'natural', 'landuse', 'landcover', 'leisure', 'amenity', 'boundary', 'route', 'piste:type', 'aerialway', 'man_made', 'place', 'shop', 'tourism', 'historic', 'area:highway', 'indoor', 'addr:housenumber'];
const classOf = (t) => { for (const k of CLASS_KEYS) if (t[k] !== undefined) return k === 'highway' || k === 'barrier' || k === 'power' || k === 'natural' || k === 'landuse' || k === 'route' || k === 'man_made' ? `${k}=${t[k]}` : k; return Object.keys(t)[0] || '(untagged)'; };

const Q = (x) => Math.round(x / 128), TOL = 540;
const cost = new Map(), count = { tagged: [0, 0, 0], kept: [0, 0, 0], bld: [0, 0] };
let total = 0, gobBytes = 0;
function encode(tile) {
  const w = new W(), localStr = new Map();
  // Untagged ways a kept relation needs (members in this tile; members elsewhere are approximated away).
  const need = new Set();
  for (let i = 0; i < tile.count; i++) if (tile.type(i) === 2) {
    const f = tile.feature(i); if (!inTiles[2].has(f.id)) for (const m of f.members || []) if (m.local !== undefined) need.add(m.local);
  }
  let prevId = 0, prevType = -1, px = 0, py = 0;
  for (let i = 0; i < tile.count; i++) {
    // Tagged = has a tag other than import noise (CanVec's multipolygon rings carry only source=*).
    const type = tile.type(i), f = tile.feature(i), tags = f.tags || {}, tagged = Object.keys(tags).some(k => k !== "" && !NOISE.test(k));   // ("": an empty tag table, as the decoder gives it)
    if (type === 1 && !tagged && !need.has(i)) continue;
    const start = w.a.length;
    if (type !== prevType) { w.v(0); prevType = type; prevId = 0; }
    w.v(f.id - prevId + 1); prevId = f.id;
    const kv = Object.entries(tags).filter(([k]) => k !== "" && !NOISE.test(k));
    w.v(kv.length);
    for (const [k, v] of kv) for (const s of [k, v]) {
      if (codes.has(s)) w.v(2 * codes.get(s));
      else if (localStr.has(s)) w.v(2 * localStr.get(s) + 1);
      else { localStr.set(s, localStr.size); w.v(2 * (localStr.size - 1) + 1); w.str(s); }
    }
    if (tagged && type > 0) count.tagged[type]++;
    // Buildings: the tiles draw them all (merged at z14, so most can't be found by ID; a highlight finds the blob under the label point).
    const isBld = tags.building !== undefined || tags['building:part'] !== undefined;
    if (type === 1 && isBld) count.bld[inTiles[1].has(f.id) ? 0 : 1]++;
    const keepGeom = type > 0 && (tagged ? !(isBld || inTiles[type].has(f.id)) : true);
    if (type === 0) { if (f.x !== undefined) { w.s(Q(f.x) - px); w.s(Q(f.y) - py); px = Q(f.x); py = Q(f.y); } }
    else if (type === 1 && f.coords) {
      const c = f.coords, n = c.length / 2;
      if (!keepGeom) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = 0; k < n; k++) { x0 = Math.min(x0, c[2 * k]); x1 = Math.max(x1, c[2 * k]); y0 = Math.min(y0, c[2 * k + 1]); y1 = Math.max(y1, c[2 * k + 1]); }
        const cx = Q((x0 + x1) / 2), cy = Q((y0 + y1) / 2); w.s(cx - px); w.s(cy - py); px = cx; py = cy; w.v(Q(x1 - x0)); w.v(Q(y1 - y0));
      } else {
        if (tagged) count.kept[1]++;
        const cc = simplify(c, TOL); let lx = null, ly; const kept = [];
        for (let k = 0; k < cc.length / 2; k++) { const x = Q(cc[2 * k]), y = Q(cc[2 * k + 1]); if (x !== lx || y !== ly) kept.push(x, y); lx = x; ly = y; }
        w.v(kept.length / 2); for (let k = 0; k < kept.length; k += 2) { w.s(kept[k] - px); w.s(kept[k + 1] - py); px = kept[k]; py = kept[k + 1]; }
      }
    } else if (type === 2) {
      if (keepGeom) count.kept[2]++;
      const b = f.bounds; if (b) { const cx = Q((b.minX + b.maxX) / 2), cy = Q((b.minY + b.maxY) / 2); w.s(cx - px); w.s(cy - py); px = cx; py = cy; w.v(Q(b.maxX - b.minX)); w.v(Q(b.maxY - b.minY)); }
      const ms = f.members || []; w.v(ms.length);
      for (const m of ms) { if (m.local !== undefined) w.v(2 * m.local); else { w.v(2 * m.tip + 1); w.v(m.tex); } w.v(codes.has(m.role) ? 2 * codes.get(m.role) : 1); }
    }
    if (keepGeom && type === 1) { const k = tagged ? classOf(tags) : '(untagged member ways)'; cost.set(k, (cost.get(k) || 0) + w.a.length - start); }
  }
  const raw = w.a.length;
  return [deflateRawSync(Buffer.from(w.a), { level: 9 }).length, raw];
}
let rawTotal = 0, keptRaw = 0;
for (const tip of tips) {
  const tile = await gob.loadTile(tip);
  gobBytes += gob.catalog.tiles.get(tip).size;
  const [z, raw] = encode(tile); total += z; rawTotal += raw;
}
for (const v of cost.values()) keptRaw += v;
const size = (await stat(gobPath)).size;
console.log(`${tips.length} tiles; GOB ${(size / 1e6).toFixed(0)} MB; sidecar ~${(total / 1e6).toFixed(0)} MB (${(100 * total / gobBytes).toFixed(0)}% of GOB tiles)`);
console.log(`tagged ways in tiles: ${count.tagged[1] - count.kept[1]} of ${count.tagged[1]} (${(100 - 100 * count.kept[1] / count.tagged[1]).toFixed(1)}%); relations in tiles: ${count.tagged[2] - count.kept[2]} of ${count.tagged[2]}`);
console.log(`buildings: ${count.bld[0]} with their own ID in the tiles, ${count.bld[1]} only inside a merged blob`);
console.log(`kept geometry is ${(100 * keptRaw / rawTotal).toFixed(0)}% of the sidecar (uncompressed); by class:`);
for (const [k, v] of [...cost].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${k.padEnd(36)} ${(100 * v / rawTotal).toFixed(1)}%`);
