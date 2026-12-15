// Estimates how small a "GOB Lite" could be: re-encodes a random sample of planet GOB tiles under
// progressively more lossy rules, deflates each tile, and compares with the GOB's own tile sizes.
//   node tools/gob-lite/measure.mjs [N]
import { deflateRawSync } from 'node:zlib';
import { openGob } from '../../js/gob/index.js';
import { allTiles } from '../../js/gob/archive.js';

const N = +(process.argv[2] || 40);
import { open as fsOpen } from 'node:fs/promises';
// GOB=path reads a local bundle and measures every tile; otherwise the planet GOB, sampled.
let gob, local = process.env.GOB;
if (local) {
  const fh = await fsOpen(local);
  gob = await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } });
} else gob = await openGob();
const codes = new Map(gob.meta.strings.map((s, i) => [s, i]));
const tips = [...allTiles(gob.meta.tileIndex, gob.meta.zoomLevels).keys()].filter(t => gob.catalog.tiles.get(t)?.size);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const sample = local ? tips : [...new Set(Array.from({ length: N }, () => tips[Math.floor(rnd() * tips.length)]))];

class W { constructor() { this.a = []; } v(n) { n = Math.floor(n); while (n >= 128) { this.a.push((n % 128) | 128); n = Math.floor(n / 128); } this.a.push(n); }
  s(n) { this.v(n < 0 ? -2 * n - 1 : 2 * n); } str(x) { const b = Buffer.from(x); this.v(b.length); for (const c of b) this.a.push(c); } }

const NOISE = /^(source|source:.*|.*:source|note|note:.*|fixme|FIXME|created_by|tiger:.*|check_date.*|attribution|import_uuid|nhd:.*|gnis:.*|lacounty:.*|yh:.*|osak:.*|ref:bag.*|massgis:.*|geodesk:.*)$/;
const isBuilding = (t) => t.building !== undefined || t['building:part'] !== undefined;
/** Douglas-Peucker on a flat [x, y, ...] array, tolerance in the same units. */
function simplify(c, tol) {
  const n = c.length / 2; if (n < 3 || !tol) return c;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const ax = c[2 * a], ay = c[2 * a + 1], dx = c[2 * b] - ax, dy = c[2 * b + 1] - ay, L = Math.hypot(dx, dy) || 1;
    let best = -1, bd = tol;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((c[2 * k] - ax) * dy - (c[2 * k + 1] - ay) * dx) / L; if (d > bd) { bd = d; best = k; } }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out = []; for (let k = 0; k < n; k++) if (keep[k]) out.push(c[2 * k], c[2 * k + 1]); return out;
}

/** One tile under rules { q: coordinate shift (0 = full precision), buildings: 'full'|'point', noise: drop } */
function encode(tile, rules) {
  const sec = { ids: new W(), tags: new W(), nodes: new W(), ways: new W(), buildings: new W(), members: new W() };
  let w = sec.ids; const localStr = new Map();
  const q = 2 ** rules.q, Q = (x) => Math.round(x / q);
  let prevId = 0, prevType = -1, px = 0, py = 0;
  for (let i = 0; i < tile.count; i++) {
    const type = tile.type(i), f = tile.feature(i);
    const tags = f.tags || {};
    const untagged = !Object.keys(tags).length;
    if ((rules.all && type === 1 && untagged) || (rules.dropUntaggedNodes && type === 0 && untagged)) continue;
    if (type !== prevType) { w.v(0); prevType = type; prevId = 0; }
    w = sec.ids; w.v(f.id - prevId + 1); prevId = f.id; w = sec.tags;
    const kv = Object.entries(tags).filter(([k]) => !(rules.noise && NOISE.test(k)));
    w.v(kv.length);
    for (const [k, v] of kv) for (const s of [k, v]) {
      if (codes.has(s)) w.v(2 * codes.get(s));
      else if (localStr.has(s)) w.v(2 * localStr.get(s) + 1);
      else { localStr.set(s, localStr.size); w.v(2 * (localStr.size - 1) + 1); w.str(s); }
    }
    w = type === 0 ? sec.nodes : type === 2 ? sec.members : isBuilding(tags) ? sec.buildings : sec.ways;
    if (type === 0 && rules.dropUntaggedNodes && !Object.keys(tags).length) { }
    else if (type === 0) { if (f.x !== undefined) { w.s(Q(f.x) - px); w.s(Q(f.y) - py); px = Q(f.x); py = Q(f.y); } }
    else if (rules.all && type === 1 && f.coords && !Object.keys(tags).length) { /* untagged way: dropped */ }
    else if (rules.all && type === 2) {
      const b = f.bounds; if (b) { const cx = Q((b.minX + b.maxX) / 2), cy = Q((b.minY + b.maxY) / 2); w.s(cx - px); w.s(cy - py); px = cx; py = cy; w.v(Q(b.maxX - b.minX)); w.v(Q(b.maxY - b.minY)); }
    }
    else if (type === 1 && f.coords) {
      const c = f.coords, n = c.length / 2;
      if (rules.all || (rules.buildings === 'point' && isBuilding(tags)) || (rules.areas === 'point' && f.area && Object.keys(tags).length)) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = 0; k < n; k++) { x0 = Math.min(x0, c[2 * k]); x1 = Math.max(x1, c[2 * k]); y0 = Math.min(y0, c[2 * k + 1]); y1 = Math.max(y1, c[2 * k + 1]); }
        // label point (bbox centre stands in for polylabel: same size) and bbox extent
        const cx = Q((x0 + x1) / 2), cy = Q((y0 + y1) / 2);
        w.s(cx - px); w.s(cy - py); px = cx; py = cy; w.v(Q(x1 - x0)); w.v(Q(y1 - y0));
      } else {
        let lx = null, ly, kept = [];
        const cc = simplify(c, rules.tol || 0);
        for (let k = 0; k < cc.length / 2; k++) { const x = Q(cc[2 * k]), y = Q(cc[2 * k + 1]); if (x !== lx || y !== ly) kept.push(x, y); lx = x; ly = y; }
        w.v(kept.length / 2);
        for (let k = 0; k < kept.length; k += 2) { w.s(kept[k] - px); w.s(kept[k + 1] - py); px = kept[k]; py = kept[k + 1]; }
      }
    } else if (type === 2) {
      const ms = f.members || [];
      w.v(ms.length);
      for (const m of ms) { const role = m.role;
        if (m.local !== undefined) w.v(2 * m.local); else { w.v(2 * m.tip + 1); w.v(m.tex); }
        w.v(codes.has(role) ? 2 * codes.get(role) : 1);
      }
    }
  }
  const z = (a) => deflateRawSync(Buffer.from(a), { level: 9 }).length;
  const all = Object.values(sec).flatMap(x => x.a);
  if (rules.sections) for (const k in sec) rules.sections[k] = (rules.sections[k] || 0) + z(sec[k].a);
  return z(all);
}

const variants = [
  ['re-encoded, full precision, no way-node IDs', { q: 0, buildings: 'full', noise: false }],
  ['+ ~1 m precision', { q: 7, buildings: 'full', noise: false }],
  ['+ buildings as label point + bbox', { q: 7, buildings: 'point', noise: false }],
  ['  (1 m, full buildings, by section)', { q: 7, buildings: 'full', noise: false, sections: {} }],
  ['+ drop source/note/fixme/import tags', { q: 7, buildings: 'point', noise: true }],
  ['  same, ~5 m precision', { q: 9, buildings: 'point', noise: true }],
  ['1 m + buildings point + simplify 2 m', { q: 7, buildings: 'point', noise: true, tol: 215 }],
  ['1 m + buildings point + simplify 5 m', { q: 7, buildings: 'point', noise: true, tol: 540 }],
  ['1 m + every tagged area as point + bbox', { q: 7, buildings: 'point', areas: 'point', noise: true }],
  ['  same + simplify 5 m', { q: 7, buildings: 'point', areas: 'point', noise: true, tol: 540 }],
  ['everything as point + bbox, no geometry, 1 m', { q: 7, all: true, noise: true }],
  ['  same, ~5 m', { q: 9, all: true, noise: true }],
  ['  same, ~5 m, untagged nodes dropped too', { q: 9, all: true, noise: true, dropUntaggedNodes: true }],
];
const tot = new Array(variants.length).fill(0);
let gobBytes = 0, done = 0;
const LIMIT = 6;
for (let k = 0; k < sample.length; k += LIMIT) {
  await Promise.all(sample.slice(k, k + LIMIT).map(async (tip) => {
    const tile = await gob.loadTile(tip);
    gobBytes += gob.catalog.tiles.get(tip).size;
    variants.forEach(([, r], j) => { tot[j] += encode(tile, r); });
    done++;
  }));
}
const planet = local ? (await fh2size(local)) : (gob.info.size ?? 72729500391);
console.log(`${done} tiles, GOB ${(gobBytes / 1e6).toFixed(1)} MB compressed`);
variants.forEach(([name], j) => console.log(`${name.padEnd(48)} ${(100 * tot[j] / gobBytes).toFixed(0).padStart(4)}%  ~${(planet * tot[j] / gobBytes / 1e9).toFixed(1)} GB ${local ? 'whole file' : 'planet'}`));
const sect = variants.find(v => v[1].sections)[1].sections, st = Object.values(sect).reduce((a, b) => a + b, 0);
console.log('sections at 1 m, full buildings (each deflated alone):', Object.entries(sect).map(([k, v]) => `${k} ${(100 * v / st).toFixed(0)}%`).join(', '));

async function fh2size(p) { const { stat } = await import('node:fs/promises'); return (await stat(p)).size; }
