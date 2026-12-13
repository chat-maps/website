// Spike: read a GeoDesk GOL (v2) over HTTP range requests. Layout from libgeodesk
// (FeatureStore.h, TileQueryTask.cpp, FeaturePtr.h, GlobalTagIterator.h, LocalTagIterator.h,
// WayCoordinateIterator.cpp, RelatedIterator.h, ExportTablePtr.h). Read-only; nodes and ways get
// coordinates, relations get their members with coordinates (rings are not assembled).
// A spike for chat-maps/website#159: measures bytes and requests, not a finished reader.
import { walkTileIndex } from '../../js/gob/archive.js';

const PAGE = 4096;

/** Block cache over a URL: reads whole aligned blocks, dedupes in-flight fetches, limits concurrency. */
export class BlockSource {
  constructor(url, { block = 65536, parallel = 16 } = {}) {
    Object.assign(this, { url, block, parallel });
    this.blocks = new Map(); this.active = 0; this.queue = [];
    this.stats = { requests: 0, bytes: 0 };
  }
  async #fetchBlock(n) {
    while (this.active >= this.parallel) await new Promise(r => this.queue.push(r));
    this.active++;
    try {
      const start = n * this.block, end = start + this.block - 1;
      const res = await fetch(this.url, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status !== 206) throw new Error(`HTTP ${res.status} for bytes ${start}-${end}`);
      const b = new Uint8Array(await res.arrayBuffer());
      this.stats.requests++; this.stats.bytes += b.length;
      return b;
    } finally { this.active--; this.queue.shift()?.(); }
  }
  block_(n) {
    let p = this.blocks.get(n);
    if (!p) { p = this.#fetchBlock(n); this.blocks.set(n, p); }
    return p;
  }
  /** Bytes [off, off+len) as a Uint8Array. */
  async read(off, len) {
    const first = Math.floor(off / this.block), last = Math.floor((off + len - 1) / this.block);
    const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.block_(first + i)));
    if (parts.length === 1) { const s = off - first * this.block; return parts[0].subarray(s, s + len); }
    const out = new Uint8Array(len); let o = 0;
    for (let i = 0; i < parts.length; i++) {
      const s = i === 0 ? off - first * this.block : 0;
      const e = Math.min(parts[i].length, off + len - (first + i) * this.block);
      out.set(parts[i].subarray(s, e), o); o += e - s;
    }
    return out;
  }
}

const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function shortVarString(b, p) {   // ShortVarString: varint length (1-2 bytes) + UTF-8
  let len = b[p++];
  if (len & 0x80) len = (len & 0x7f) | (b[p++] << 7);
  return [new TextDecoder().decode(b.subarray(p, p + len)), p + len];
}

export async function openGol(src) {
  const h = dv(await src.read(0, 512));
  const u = (o) => h.getUint32(o, true);
  if (u(0) !== 0x1CE50D6E) throw new Error('not a GOL');
  const meta = await src.read(0, u(20) + 4096);
  const m = dv(meta);
  const strings = [];
  { let p = u(84); const n = m.getUint16(p, true); p += 2;
    for (let i = 0; i < n; i++) { let s; [s, p] = shortVarString(meta, p); strings.push(s); } }
  const codes = new Map(strings.map((s, i) => [s, i]));
  const categories = new Map();
  { const p = u(88), n = m.getInt32(p, true);
    for (let i = 0; i < n; i++) categories.set(m.getUint16(p + 4 + 4 * i, true), m.getUint16(p + 6 + 4 * i, true)); }
  const snap = 128 + 64 * h.getUint8(17);
  const tipCount = u(108);
  const index = new Uint32Array((await src.read(u(snap + 24) * PAGE, tipCount * 4)).slice().buffer);
  return { src, strings, codes, categories, index, zoomLevels: h.getUint16(96, true),
           revision: u(snap), timestamp: new Date(Number(h.getBigInt64(snap + 8, true))) };
}

/** A view of one tile: reads at tile-relative offsets. */
export class TileReader {
  constructor(gol, tip) { this.gol = gol; this.base = (gol.index[tip] >>> 2) * PAGE; }
  async bytes(ofs, len) { return this.gol.src.read(this.base + ofs, len); }
  async i32(ofs) { return dv(await this.bytes(ofs, 4)).getInt32(0, true); }
}

function decodeValue(type, v, strings, b, valueOfs) {
  switch (type) {
    case 0: return String(v - 256);                       // narrow number
    case 1: return strings[v];                            // global string
    case 2: { const mant = Math.floor(v / 4) - 256, scale = v & 3;
              if (!scale) return String(mant);
              const neg = mant < 0, d = String(Math.abs(mant)).padStart(scale + 1, '0');
              return (neg ? '-' : '') + d.slice(0, -scale) + '.' + d.slice(-scale); }
    case 3: return null;                                  // local string: resolved by caller
  }
}

/** Tags of the feature at tile offset f. Reads a window around the tag table. */
async function readTags(t, f, strings, WIN = 512) {
  try { return await readTags1(t, f, strings, WIN); }
  catch (e) { if (e instanceof RangeError && WIN < 1 << 20) return readTags(t, f, strings, WIN * 8); throw e; }
}
async function readTags1(t, f, strings, WIN) {
  const ppTags = f + 8;
  const tagged = ppTags + await t.i32(ppTags);
  const tp = tagged & ~1, hasLocal = tagged & 1;
  const lo = Math.max(0, tp - WIN);
  const b = await t.bytes(lo, 2 * WIN);
  const d = dv(b);
  const at = (o) => o - lo;
  const tags = {};
  const local = async (ofs) => {                          // a local string at tile offset ofs
    if (ofs >= lo && ofs + 2 < lo + b.length) {
      const [s, e] = shortVarString(b, at(ofs)); if (e <= b.length) return s;
    }
    const bb = await t.bytes(ofs, 1024); return shortVarString(bb, 0)[0];
  };
  // global tags, forward
  let ofs = tp;
  for (;;) {
    const kb = d.getUint16(at(ofs), true);
    const last = kb & 0x8000;
    if (kb === 0xffff) break;                             // empty table
    const wide = kb & 2, type = kb & 3;
    const vOfs = ofs + 2;
    const v = wide ? d.getUint32(at(vOfs), true) : d.getUint16(at(vOfs), true);
    const key = strings[(kb >> 2) & 0x1fff];
    tags[key] = type === 3 ? await local(vOfs + d.getInt32(at(vOfs), true)) : decodeValue(type, v, strings);
    ofs += 4 + (kb & 2);
    if (last) break;
  }
  // local tags, backward
  if (hasLocal) {
    const origin = tp & ~3;
    let o = tp;
    for (;;) {
      o -= 4;
      const kb = d.getInt32(at(o), true);
      o -= 2 + (kb & 2);
      const wide = kb & 2, type = kb & 3;
      const v = wide ? d.getUint32(at(o), true) : d.getUint16(at(o), true);
      const key = await local(origin + ((kb >> 1) & ~3));
      tags[key] = type === 3 ? await local(o + d.getInt32(at(o), true)) : decodeValue(type, v, strings);
      if (kb & 4) break;
    }
  }
  return tags;
}

function readVarint(b, p) { let v = 0, s = 0, c; do { c = b[p++]; v |= (c & 0x7f) << s; s += 7; } while (c & 0x80); return [v >>> 0, p]; }
function readSVarint(b, p) { const [v, q] = readVarint(b, p); return [(v >>> 1) ^ -(v & 1), q]; }

async function wayCoords(t, f, minX, minY, area) {
  const body = f + 12 + await t.i32(f + 12);
  let b = await t.bytes(body, 64);
  let [n] = readVarint(b, 0);
  if (n * 10 + 5 > b.length) b = await t.bytes(body, n * 10 + 5);
  let p; [n, p] = readVarint(b, 0);
  const out = new Int32Array((n + (area ? 1 : 0)) * 2);
  let x = minX, y = minY, dx, dy;
  for (let i = 0; i < n; i++) {
    [dx, p] = readSVarint(b, p); [dy, p] = readSVarint(b, p);
    x += dx; y += dy; out[2 * i] = x; out[2 * i + 1] = y;
  }
  if (area) { out[2 * n] = out[0]; out[2 * n + 1] = out[1]; }
  return out;
}

const TYPE_NAMES = ['node', 'way', 'relation'];

/**
 * Query: box in GeoDesk int32 Mercator units, spec as chat-map matchTags ({key: value|[values]|'*'}),
 * types subset of node/way/relation. Returns { features, stats }.
 */
export async function query(gol, box, spec, types = ['node', 'way', 'relation'], { clip = false } = {}) {
  const keys = Object.keys(spec);
  // Every key must match: a root is useful only if it can hold every indexed key.
  let need = 0;
  for (const k of keys) { const c = gol.categories.get(gol.codes.get(k)); if (c) need |= 1 << (c - 1); }
  const want = Object.entries(spec).map(([k, v]) => [k, v === '*' ? null : new Set([].concat(v).map(String))]);
  const match = (tags) => want.every(([k, vs]) => tags[k] !== undefined && (!vs || vs.has(tags[k])));
  const tips = [];
  walkTileIndex(gol.index, gol.zoomLevels, box, (t) => { if ((gol.index[t.tip] & 3) !== 0) tips.push(t.tip); });
  const features = [], counts = { candidates: 0, tagReads: 0, roots: 0, rootsUsed: 0 };
  const inBox = (x0, y0, x1, y1) => !(x0 > box.maxX || y0 > box.maxY || x1 < box.minX || y1 < box.minY);
  const tileIndexes = [];
  if (types.includes('node')) tileIndexes.push([8, 'node']);
  if (types.includes('way')) tileIndexes.push([12, 'way'], [16, 'way']);
  if (types.includes('relation')) tileIndexes.push([20, 'relation'], [16, 'relation']);

  const seen = new Set();
  await Promise.all(tips.map(async (tip) => {
    const t = new TileReader(gol, tip);
    await Promise.all(tileIndexes.map(async ([ofs, kind]) => {
      const rel = await t.i32(ofs);
      if (!rel) return;
      let p = ofs + rel;
      const roots = [];
      for (;;) {
        const b = dv(await t.bytes(p, 8));
        const ptr = b.getInt32(0, true), keyBits = b.getInt32(4, true);
        counts.roots++;
        if ((keyBits & need) === need) roots.push(p + (ptr ^ (ptr & 1)));
        if (ptr & 1) break;
        p += 8;
      }
      counts.rootsUsed += roots.length;
      const isNode = ofs === 8;
      const branch = async (p) => {
        const b = dv(await t.bytes(p, 20 * 16));
        const kids = [];
        for (let i = 0; ; i++) {
          const q = 20 * i, ptr = b.getInt32(q, true);
          if (inBox(b.getInt32(q + 4, true), b.getInt32(q + 8, true), b.getInt32(q + 12, true), b.getInt32(q + 16, true)))
            kids.push((ptr & 2 ? leaf : branch)(p + q + (ptr & ~3)));
          if (ptr & 1) break;
        }
        await Promise.all(kids);
      };
      const leaf = async (p) => {
        const b = dv(await t.bytes(p, 32 * 16 + 8));
        const hits = [];
        for (let q = 0; ; ) {
          let f, flags, x0, y0, x1, y1;
          if (isNode) { x0 = x1 = b.getInt32(q, true); y0 = y1 = b.getInt32(q + 4, true); flags = b.getInt32(q + 8, true); f = p + q + 8; }
          else { x0 = b.getInt32(q, true); y0 = b.getInt32(q + 4, true); x1 = b.getInt32(q + 8, true); y1 = b.getInt32(q + 12, true); flags = b.getInt32(q + 16, true); f = p + q + 16; }
          const type = (flags >> 3) & 3;
          // multitile copies: real code skips by MULTITILE flags; the spike dedupes by id below
          if (inBox(x0, y0, x1, y1) && TYPE_NAMES[type] === kind) hits.push([f, flags, x0, y0, type]);
          if (flags & 1) break;
          q += isNode ? 20 + (flags & 4) : 32;
        }
        await Promise.all(hits.map(async ([f, flags, x0, y0, type]) => {
          counts.candidates++;
          const tags = await readTags(t, f, gol.strings); counts.tagReads++;
          if (!match(tags)) return;
          const hb = dv(await t.bytes(f, 8));
          const id = Number(hb.getBigUint64(0, true) >> 12n);
          const key = type + '/' + id;
          if (seen.has(key)) return; seen.add(key);
          const feat = { type: TYPE_NAMES[type], id, tags, tip };
          if (type === 0) feat.xy = [x0, y0];
          else if (type === 1) feat.coords = await wayCoords(t, f, x0, y0, flags & 2);
          else feat.f = f;
          features.push(feat);
        }));
      };
      await Promise.all(roots.map(branch));
    }));
  }));
  const scan = { ...gol.src.stats };
  // relation members, once per relation
  const memberStats = { members: 0, foreign: 0, foreignTiles: new Set(), nested: 0, missingTiles: 0 };
  const wayCache = new Map();
  await Promise.all(features.filter(f => f.type === 'relation').map(async (rel) => {
    rel.members = await readMembers(gol, rel.tip, rel.f, memberStats, wayCache, clip ? new Set(tips) : null);
    delete rel.f;
  }));
  memberStats.foreignTiles = memberStats.foreignTiles.size;
  return { features, tiles: tips.length, counts, scan, memberStats };
}

const START_TIP = 0x4000, MEMBERS_START_TEX = 0x400;

/** The feature for a member: tile reader and tile-relative feature offset. */
async function exportedFeature(gol, tip, tex, stats) {
  if (!(gol.index[tip] & 3)) { stats.missingTiles++; return null; }
  const t = new TileReader(gol, tip);
  const pExports = 24 + await t.i32(24);
  const slot = pExports + tex * 4;
  const rel = await t.i32(slot);
  return rel ? [t, slot + rel] : null;
}

async function featureGeometry(t, f, wayCache, gol) {
  const b = dv(await t.bytes(f - 16, 24));
  const flags = b.getInt32(16, true), type = (flags >> 3) & 3;
  const id = Number(b.getBigUint64(16, true) >> 12n);
  if (type === 0) return { type: 'node', id, xy: [b.getInt32(8, true), b.getInt32(12, true)] };
  if (type === 2) return { type: 'relation', id };
  const key = id;
  if (!wayCache.has(key)) wayCache.set(key, wayCoords(t, f, b.getInt32(0, true), b.getInt32(4, true), flags & 2));
  return { type: 'way', id, coords: await wayCache.get(key) };
}

/** Members of the relation at tile offset f of tile `tip`, with geometry for nodes and ways
 *  (libgeodesk RelatedIterator / MemberIterator, ExtraFlags = 1, Step = 2). */
async function readMembers(gol, tip, f, stats, wayCache, only, WIN = 4096) {
  const t = new TileReader(gol, tip);
  const body = f + 12 + await t.i32(f + 12);
  const b = await t.bytes(body, WIN);
  const d = dv(b);
  if (d.getInt32(0, true) === 0) return [];
  const refs = [];
  let p = 0, curTip = START_TIP, curTex = MEMBERS_START_TEX, member = 0, role = '';
  try {
    while (!(member & 1)) {
      const cur = p;
      const lower = d.getUint16(p, true); p += 2;
      const foreign = lower & 2;
      if (foreign) {
        if (lower & 16) { member = (d.getUint16(p, true) << 16) | lower; p += 2; }
        else member = (lower << 16) >> 16;
        if (member & 8) {
          let td = d.getInt16(p, true); p += 2;
          if (td & 1) { td = (td & 0xffff) | (d.getInt16(p, true) << 16); p += 2; }
          curTip += td >> 1;
        }
        curTex += member >> 5;
      } else { member = (d.getUint16(p, true) << 16) | lower; p += 2; }
      if (member & 4) {
        const roleOfs = p;
        let raw = d.getUint16(p, true);
        if (raw & 1) { p += 2; role = gol.strings[raw >> 1]; }
        else { raw = d.getInt32(p, true); p += 4; role = { local: body + roleOfs + (raw >> 1) }; }
      }
      if (foreign) refs.push({ tip: curTip, tex: curTex, role });
      else refs.push({ local: ((body + cur) & ~3) + ((member & 0xfffffff8) >> 1), role });
    }
  } catch (e) {
    if (e instanceof RangeError && WIN < 1 << 22) return readMembers(gol, tip, f, stats, wayCache, only, WIN * 8);
    throw e;
  }
  return Promise.all(refs.map(async (r) => {
    stats.members++;
    let loc;
    if (r.local !== undefined) loc = [t, r.local];
    else if (only && !only.has(r.tip)) { stats.clipped = (stats.clipped || 0) + 1; return { role: r.role, clipped: true }; }
    else { stats.foreign++; stats.foreignTiles.add(r.tip); loc = await exportedFeature(gol, r.tip, r.tex, stats); }
    if (typeof r.role === 'object') r.role = shortVarString(await t.bytes(r.role.local, 256), 0)[0];
    if (!loc) return { role: r.role, missing: true };
    const g = await featureGeometry(loc[0], loc[1], wayCache, gol);
    if (g.type === 'relation') stats.nested++;
    return { ...g, role: r.role };
  }));
}
