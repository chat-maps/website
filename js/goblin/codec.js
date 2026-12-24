// SPDX-License-Identifier: AGPL-3.0-only
// A goblin build's tile format (codec 11: goblin-rs themed writes it, codec.rs, byte for
// byte; goblin-13 and -14's packs), zstd'd or gzipped on top. A tile (or a theme's chunk
// of one, or a piece of that) is a list of records, as js/goblin/index.js reads them:
//   { t: "n"|"w"|"r", id, tags, p?: [lon, lat], b?: [w, s, e, n], tl?: true|"blob",
//     pt?, wz?, ca?, cl?, g?: geometry, o?: coarse geometry, m?: [[t, id, role], …],
//     pa?: [id, …], j?: [[index, node id], …] }
//
// Numbers are varints (7 bits a byte, low first), signed ones zigzag (0, -1, 1, -2, …).
// Coordinates are whole cells of the tile grid, a cell 64 GeoDesk units (a z14 tile is
// 4096 of them a side, the basemap's own: ~0.6 m × cos(latitude)): toCell, fromCell.
//
// A tile is, in order:
//   a byte      what's in it: WATER (4), LINKS (8). (1 was key sets, a tile's other way
//               to keep its tags; no build writes them since #786, and none is read.)
//   strings     every key, value and role, most used first: a count, then each one's
//               length and UTF-8 bytes. A value that is a whole number written the one
//               way (NUMBER: 0, or 1 to 15 digits without a leading 0; "007", "-3" and
//               "1.5" are strings) is kept as that number, not here.
//   tag sets    a count, then each set, most used first: its count of tags, then each
//               one's key (a string) and value (0, a number; else 1 + its string). A
//               set takes in all the numbers of a key as one (building:levels=3 and =4
//               are the same set).
//   records     their count
//   streams     each one's length, then each one: flags, ids, sets, vals, pts, boxes,
//               shape, coords, members, and with LINKS, links.
// A record, in the streams:
//   flags   a byte: its type (0 n, 1 w, 2 r), 4 a box (b) and no shape, tl << 3 (0 none,
//           1 true, 2 "blob", 3 found by its point: pt), 32 a shape (g), 64 a coarse one
//           (o), 128 members (m)
//   ids     its ID from the last of its type's (zigzag)
//   sets    its tag set
//   vals    the numbers its tag set leaves out, in its tags' order
//   pts     with no shape, its label point from the last (or, after a record with a
//           shape, from its first point; zigzag x, y); a record with a shape has none: the
//           reader needs one only for a record with nothing to draw
//   boxes   with a box, its west, south from the point and east, north to it; found by its
//           point (tl 3), its size, its bigger side rounded up to a power of two metres,
//           as that power (tools/goblin-rs tilepoint.rs); with WATER and tl 1, 0, or 1 +
//           (wz - 6) + 9 × s, s 0 no size, 1 + 2 × ca (its area, areaCode), 2 + 2 × cl
//           (its length's)
//   shape   its shape (g), then its coarse one (o): a geometry's type (GEOMS), then for a
//           Polygon or MultiLineString its count of lines, for a MultiPolygon its count of
//           polygons and each one's of rings, for a GeometryCollection its count and each.
//           A line is k × 8 + bits: 1, closed (its last point, the first again, left out);
//           4, square; 4 and 2, mostly square (below); 2 without 4, on the coarse grid (below).
//   coords  each point from the last written, label points too (zigzag x, y); a record
//           with a shape takes its box from it
//   members each's type + 3 × its role (a string), and its ID from the last member's
//   links   its count of parents (pa) and each's ID from the last parent's in the tile
//           (zigzag); a way's then its count of junctions (j), each one's index from its
//           last junction's (or 0), and its node's ID from the last junction's node's
//
// A line on the coarse grid (goblin-15, #933: land's big areas and waterways, codec.rs
// coarse_of): its points are whole cells 4 times as big (COARSE, ~2.4 m × cos(latitude)),
// each from the last written's place on that grid (toCoarse: the nearest, halves up).
//
// A building's ring can be "square": every corner a right angle (tools/goblin-rs
// square.rs fits it). In the shapes, its angle, 0 to 89 whole degrees anticlockwise from
// east; in the coords, its first corner (as any point, then two zigzag numbers, its x and
// y in eighths of a cell from 8 × it: -4 to 4, fromEighth), then k - 2 zigzag numbers.
// Its walls W0, W1, … W(k-1) go round by turns along the angle (W0, W2, …) and across it
// (W1, W3, …), and its corners are where each meets the next: the first W0 and W1, the
// last W(k-1) and W0. Each number, for W2 to W(k-1), is where that wall is (in 0.1 m
// steps, STEP11, square to it) from the wall two before; W0 and W1 are where the first
// corner is, and the way back to them is left out. Turned by -angle, then, W0 is y = 0,
// W1 x = 0, W2 y = 0.1 × the first number, and so on (squareCorners).
// A ring can be "mostly square": square but for a few of its walls, the "free" ones, each
// a straight line between the walls either side. Its k corners go round from the end of a
// free wall, so its last wall, back to its first corner, is free, and left out. In the
// shapes: its angle, then free walls but the last × 2 + the way of its first square wall
// (1: along the angle, 0: across), then for each free wall but the last, the walls since
// the one before (or the start) × 2 + the way of the square wall after it. In the coords:
// its first corner (as a square ring's), then each wall but the last: a square one, one
// zigzag number, where it goes along its way; a free one, two, along the angle and across
// it; square walls taking turns along and across between free ones (mostlyRing).
// Metres to degrees: 111195 m a degree of latitude, times cos(latitude) of longitude, at
// the first corner's latitude; Math.cos and Math.sin (tools/goblin-rs, the same). A
// record's box takes in a square or mostly-square ring's corners rounded to cells.
// (goblin-rs keeps a record's square rings' numbers in its sq, one per line of its g:
// [angle, ...numbers], or [-(angle + 1), head…, numbers…] for a mostly-square one, or else
// 0 or 1, written as any line.)

import { lonFromX, latFromY } from "../gob/mercator.js";

export const CODEC = 11, FORMAT = "goblin-14"; // what goblin-rs themed writes
// The formats read: goblin-15, with LAND_GRID=4, is goblin-14 with lines on the coarse grid too.
export const FORMATS = [FORMAT, "goblin-15"];

const TYPES = ["n", "w", "r"];
const GEOMS = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"];

// The tile grid: a point's cell, and a cell's point (tools/goblin-rs geometry.rs
// cell and from_cell, to the bit); and to an eighth of one (a square ring's first corner).
const MAP_WIDTH = 4294967294.9999;
export const CELL = 64, EIGHTH = 8;
const gx = (lon) => (lon * MAP_WIDTH) / 360;
const gy = (lat) => (Math.log(Math.tan(((lat + 90) * Math.PI) / 360)) * MAP_WIDTH) / (Math.PI * 2);
// The coarse grid, in cells, and a cell's place on it.
export const COARSE = 4;
export const toCoarse = (v) => (v + COARSE / 2) >> 2;
export const toCell = ([lon, lat]) => [Math.round(gx(lon) / CELL), Math.round(gy(lat) / CELL)];
export const fromCell = (x, y) => [lonFromX(x * CELL), latFromY(y * CELL)];
export const toEighth = ([lon, lat]) => [Math.round(gx(lon) / EIGHTH), Math.round(gy(lat) / EIGHTH)];
export const fromEighth = (x, y) => [lonFromX(x * EIGHTH), latFromY(y * EIGHTH)];

// Metres to degrees (above), and a square ring's walls' steps (STEP11).
export const METRES = 111195, STEP11 = 0.1;
// Metres along and across a ring's angle from its first corner, as a point.
const frame = ([lon, lat], angle) => {
  const t = (angle * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), kx = METRES * Math.cos(lat * Math.PI / 180);
  return (X, Y) => [lon + (X * c - Y * s) / kx, lat + (X * s + Y * c) / METRES];
};
// A square ring's corners from its first corner (a point), in steps of `step` metres.
export function squareCorners(first, angle, d, step) {
  const h = [0], v = [0];
  for (let i = 0; i < d.length; i++) { const a = i % 2 ? v : h; a.push(a[a.length - 1] + d[i]); }
  const m = h.length, at = frame(first, angle), out = [];
  for (let j = 0; j < m; j++) { out.push(at(v[j] * step, h[j] * step)); out.push(at(v[j] * step, h[(j + 1) % m] * step)); }
  out.push([out[0][0], out[0][1]]);
  return out;
}
// A mostly-square ring's k corners, closed: from its first corner, its angle,
// its head (as in the shapes) and its numbers (STEP11).
export function mostlyRing(first, angle, k, head, nums) {
  const free = [], ways = [];
  let last = -1, way = head[0] & 1;
  for (let i = 1; i < head.length; i++) { last += 1 + Math.floor(head[i] / 2); free.push(last); ways.push(head[i] & 1); }
  const at = frame(first, angle), out = [at(0, 0)];
  let x = 0, y = 0, n = 0, fi = 0;
  for (let e = 0; e < k - 1; e++) {
    if (fi < free.length && free[fi] === e) { x += nums[n++]; y += nums[n++]; way = ways[fi++]; }
    else { if (way) x += nums[n++]; else y += nums[n++]; way ^= 1; }
    out.push(at(x * STEP11, y * STEP11));
  }
  out.push([out[0][0], out[0][1]]);
  return out;
}

// A lake's area (r.ca): the smallest whole k >= 0 with 2^(k/16) >= m2, 2^(k/16)
// as four square roots of 2^k (exact in any language: tools/goblin-rs the same).
const sixteenth = (k) => { let v = 1; for (let i = 0; i < k; i++) v *= 2; return Math.sqrt(Math.sqrt(Math.sqrt(Math.sqrt(v)))); };
export function areaCode(m2) {
  let k = 0;
  while (sixteenth(k) < m2) k++;
  return k;
}
// Square metres, from it (to within 4.4%).
export const codeArea = (k) => Math.round(sixteenth(k));

// ---------- writing ----------

class Writer {
  constructor() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
  room(k) { if (this.n + k > this.buf.length) { const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k)); b.set(this.buf); this.buf = b; } }
  u8(v) { this.room(1); this.buf[this.n++] = v; }
  uv(v) { // unsigned varint, up to 2^53
    this.room(8);
    while (v >= 128) { this.buf[this.n++] = (v % 128) | 128; v = Math.floor(v / 128); }
    this.buf[this.n++] = v;
  }
  sv(v) { this.uv(v < 0 ? -2 * v - 1 : 2 * v); } // zigzag
  bytes(b) { this.room(b.length); this.buf.set(b, this.n); this.n += b.length; }
  done() { return this.buf.subarray(0, this.n); }
}

const STREAMS = ["flags", "ids", "sets", "vals", "pts", "boxes", "shape", "coords", "members"];
const KEYSETS = 1, WATER = 4, LINKS = 8; // (KEYSETS: refused, above)

// A value kept as a number.
const NUMBER = /^(0|[1-9][0-9]{0,14})$/;
const isNum = (v) => NUMBER.test(v);
// The strings and tag sets of a tile, most used first.
function dictionary(records) {
  const uses = new Map();
  const use = (s) => uses.set(s, (uses.get(s) || 0) + 1);
  for (const r of records) {
    for (const k in r.tags) { use(k); const v = String(r.tags[k]); if (!isNum(v)) use(v); }
    for (const m of r.m || []) use(m[2] || "");
  }
  const strings = [...uses.keys()].sort((a, b) => uses.get(b) - uses.get(a));
  const sid = new Map(strings.map((s, i) => [s, i]));
  const setUses = new Map();
  const setKey = (t) => Object.entries(t).map(([k, v]) => `${sid.get(k)},${isNum(String(v)) ? "#" : sid.get(String(v))}`).join(";");
  for (const r of records) { const k = setKey(r.tags); setUses.set(k, (setUses.get(k) || 0) + 1); }
  const sets = [...setUses.keys()].sort((a, b) => setUses.get(b) - setUses.get(a));
  const setId = new Map(sets.map((s, i) => [s, i]));
  return { strings, sid, sets, setId, setKey };
}

function writeDictionary(w, { strings, sets }) {
  const enc = new TextEncoder();
  w.uv(strings.length);
  for (const s of strings) { const b = enc.encode(s); w.uv(b.length); w.bytes(b); }
  w.uv(sets.length);
  for (const s of sets) {
    const pairs = s ? s.split(";") : [];
    w.uv(pairs.length);
    for (const p of pairs) { const [k, v] = p.split(","); w.uv(+k); w.uv(v === "#" ? 0 : +v + 1); }
  }
}

const eachCoord = (g, f) => {
  switch (g.type) {
    case "Point": f(g.coordinates); break;
    case "LineString": case "MultiPoint": g.coordinates.forEach(f); break;
    case "Polygon": case "MultiLineString": for (const l of g.coordinates) l.forEach(f); break;
    case "MultiPolygon": for (const p of g.coordinates) for (const l of p) l.forEach(f); break;
    case "GeometryCollection": for (const x of g.geometries) eachCoord(x, f); break;
  }
};
// A shape's box, from its cells, as decodeTile works it out.
function boxOf(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  eachCoord(g, (c) => { const [x, y] = toCell(c); if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; });
  if (!(w <= e)) return undefined;
  return [...fromCell(w, s), ...fromCell(e, n)];
}

// A record as decodeTile gives it back: with a shape, no point, and its shape's box.
export function stored(r) {
  if (!r.g) return r;
  const { p, b, sq, ...out } = r;
  const box = boxOf(r.g);
  return box ? { ...out, b: box } : out;
}

/** A tile's bytes. */
export function encodeTile(records) {
  const water = records.some((r) => r.wz !== undefined);
  const links = records.some((r) => r.pa !== undefined || r.j !== undefined);
  const L = new Writer();
  let lastPa = 0, lastNode = 0;
  const dict = dictionary(records);
  const { sid, setId, setKey } = dict;
  const S = Object.fromEntries(STREAMS.map((k) => [k, new Writer()]));
  const nums = new Writer(); // the vals stream: the numbers
  const lastId = [0, 0, 0];
  let px = 0, py = 0; // the last label point (or, for a record without one, its shape's first coordinate)
  let cx = 0, cy = 0; // the coordinate the next is a delta from
  let first = false; // reading a record's shape, and no coordinate yet
  let sq = null, li = 0; // the record's square rings, by line of its g
  const at = (X, Y) => {
    S.coords.sv(X - cx); S.coords.sv(Y - cy); cx = X; cy = Y;
    if (first) { first = false; px = X; py = Y; }
  };
  const coord = (c) => { const [X, Y] = toCell(c); at(X, Y); };
  // A square or mostly-square ring's first corner: its cell, then eighths.
  const firstCorner = (c) => { const [X, Y] = toCell(c), [ex, ey] = toEighth(c); at(X, Y); S.coords.sv(ex - EIGHTH * X); S.coords.sv(ey - EIGHTH * Y); };
  const line = (pts) => {
    const square = sq && Array.isArray(sq[li]) ? sq[li] : null;
    li++;
    if (square && square[0] < 0) {
      // [-(angle + 1), head…, numbers…]: the head's first says how many follow it
      const nh = 1 + Math.floor(square[1] / 2);
      S.shape.uv((pts.length - 1) * 8 + 7);
      S.shape.uv(-square[0] - 1);
      for (let i = 1; i <= nh; i++) S.shape.uv(square[i]);
      firstCorner(pts[0]);
      for (let i = 1 + nh; i < square.length; i++) S.coords.sv(square[i]);
      return;
    }
    if (square) {
      S.shape.uv((square.length + 1) * 8 + 5);
      S.shape.uv(square[0]);
      firstCorner(pts[0]);
      for (let i = 1; i < square.length; i++) S.coords.sv(square[i]);
      return;
    }
    const n = pts.length, a = n && toCell(pts[0]), z = n && toCell(pts[n - 1]), closed = n > 1 && a[0] === z[0] && a[1] === z[1];
    const k = closed ? n - 1 : n;
    S.shape.uv(k * 8 + (closed ? 1 : 0));
    for (let i = 0; i < k; i++) coord(pts[i]);
  };
  const geom = (g) => {
    const type = GEOMS.indexOf(g.type);
    if (type < 0) throw new Error(`goblin: geometry ${g.type}`);
    S.shape.u8(type);
    switch (g.type) {
      case "Point": coord(g.coordinates); break;
      case "LineString": case "MultiPoint": line(g.coordinates); break;
      case "Polygon": case "MultiLineString": S.shape.uv(g.coordinates.length); g.coordinates.forEach(line); break;
      case "MultiPolygon": S.shape.uv(g.coordinates.length); for (const p of g.coordinates) { S.shape.uv(p.length); p.forEach(line); } break;
      case "GeometryCollection": S.shape.uv(g.geometries.length); g.geometries.forEach(geom); break;
    }
  };
  for (const r of records) {
    const t = TYPES.indexOf(r.t);
    const tl = r.pt !== undefined ? 3 : r.tl === "blob" ? 2 : r.tl ? 1 : 0;
    const hasB = r.b && !r.g;
    S.flags.u8(t | (hasB ? 4 : 0) | (tl << 3) | (r.g ? 32 : 0) | (r.o ? 64 : 0) | (r.m ? 128 : 0));
    S.ids.sv(r.id - lastId[t]); lastId[t] = r.id;
    S.sets.uv(setId.get(setKey(r.tags)));
    for (const k in r.tags) { const v = String(r.tags[k]); if (isNum(v)) nums.uv(+v); }
    if (!r.g) {
      const [X, Y] = toCell(r.p);
      S.pts.sv(X - px); S.pts.sv(Y - py);
      px = cx = X; py = cy = Y;
      if (hasB) { const [bw, bs] = toCell([r.b[0], r.b[1]]), [be, bn] = toCell([r.b[2], r.b[3]]); S.boxes.sv(X - bw); S.boxes.sv(Y - bs); S.boxes.sv(be - X); S.boxes.sv(bn - Y); }
      if (tl === 3) S.boxes.uv(r.pt);
    } else {
      first = true; sq = r.sq || null; li = 0;
      geom(r.g);
      first = false; sq = null;
    }
    if (water && tl === 1) S.boxes.uv(r.wz === undefined ? 0 : 1 + (r.wz - 6) + 9 * (r.ca !== undefined ? 1 + 2 * r.ca : r.cl !== undefined ? 2 + 2 * r.cl : 0));
    if (r.o) geom(r.o);
    if (r.m) {
      S.members.uv(r.m.length);
      let last = 0;
      for (const [mt, mid, role] of r.m) { S.members.uv(TYPES.indexOf(mt) + 3 * sid.get(role || "")); S.members.sv(mid - last); last = mid; }
    }
    if (links) {
      const pa = r.pa || [];
      L.uv(pa.length);
      for (const id of pa) { L.sv(id - lastPa); lastPa = id; }
      if (t === 1) {
        const j = r.j || [];
        L.uv(j.length);
        let li = 0;
        for (const [k, id] of j) { L.uv(k - li); L.sv(id - lastNode); li = k; lastNode = id; }
      }
    }
  }
  const w = new Writer();
  w.u8((water ? WATER : 0) | (links ? LINKS : 0));
  writeDictionary(w, dict);
  w.uv(records.length);
  const ps = STREAMS.map((k) => (k === "vals" ? nums.done() : S[k].done()));
  if (links) ps.push(L.done());
  for (const p of ps) w.uv(p.length);
  for (const p of ps) w.bytes(p);
  return w.done();
}

// ---------- reading ----------

// ---------- lazy tags (#842) ----------
// A record's tags as its tag set's keys and values, and the numbers it fills in, not an
// object: most of a planet-wide query's time was making one a record and collecting it
// after. Its tags (r.tags) are made when first asked for; tagOf(r, key) reads one
// without; tagsFor(r, keys) makes an object of only those (a filter's, its keys).
// A set is one array, [key, value, key, value, …], a number's value null: the record's
// numbers fill those in, in order. (One object a set, as each is kept with its records.)
// Lazy, its keys and values are the tile's strings' numbers (a value's + 1; 0, a number),
// each string decoded when first read (Strings): a count(*) of cafés reads no names.
function objectOf(kv, nums) {
  const t = {};
  for (let j = 0, k = 0; j < kv.length; j += 2) t[kv[j]] = kv[j + 1] ?? nums[k++];
  return t;
}
const DEC = new TextDecoder();
// (A lazy tile's strings, and its sets' tags once made, for those with no numbers: the
// same object for all their records, as a whole decode has it.)
class Strings {
  constructor(bytes, at) { this.bytes = bytes; this.at = at; this.got = new Array(at.length / 2); this.objs = []; }
  get(i) { return (this.got[i] ??= DEC.decode(this.bytes.subarray(this.at[2 * i], this.at[2 * i + 1]))); }
  tags(kv, nums) {
    const t = {};
    for (let j = 0, k = 0; j < kv.length; j += 2) t[this.get(kv[j])] = kv[j + 1] ? this.get(kv[j + 1] - 1) : nums[k++];
    return t;
  }
}
/** A record with its tags made only when asked for (decodeTile's lazy). */
export class Lazy {
  constructor(t, id, kv, nums, st, si) { this.t = t; this.id = id; this.kv = kv; this.nums = nums; this.st = st; this.si = si; this.own = null; }
  get tags() { return (this.own ??= this.nums ? this.st.tags(this.kv, this.nums) : (this.st.objs[this.si] ??= this.st.tags(this.kv, null))); }
  set tags(v) { this.own = v; }
}
/** A record's tag (undefined: none), its tags made or not. */
export function tagOf(r, key) {
  if (!(r instanceof Lazy) || r.own) return r.tags[key];
  const { kv, st } = r;
  for (let j = 0, k = 0; j < kv.length; j += 2) {
    const v = kv[j + 1];
    if (st.get(kv[j]) === key) return v ? st.get(v - 1) : r.nums[k];
    if (!v) k++;
  }
  return undefined;
}
/** Its tags, or (keys given, its tags not yet made) an object of only those it has. */
export function tagsFor(r, keys) {
  if (!keys || !(r instanceof Lazy) || r.own) return r.tags;
  const t = {};
  for (const k of keys) { const v = tagOf(r, k); if (v !== undefined) t[k] = v; }
  return t;
}

/** A tile's (or chunk's) records. keep(tags, type, id): if given, only the records it
 *  keeps, the others' shapes read past without being made (most of a query's, #344);
 *  with keep.keys, the keys it reads, it's shown only those.
 *  lazy: records as Lazy, their tags made only when asked for (#842). */
export function decodeTile(bytes, keep = null, { lazy = false } = {}) {
  const reader = (start) => {
    const r = { p: start };
    // (Most are one or two bytes: those read with integer math, the rest as before.)
    r.uv = () => {
      const c = bytes[r.p];
      if (c < 128) { r.p++; return c; }
      const d = bytes[r.p + 1];
      if (d < 128) { r.p += 2; return (c & 127) | (d << 7); }
      let v = 0, s = 1, x;
      do { x = bytes[r.p++]; v += (x & 127) * s; s *= 128; } while (x & 128);
      return v;
    };
    r.sv = () => { const v = r.uv(); return v < 0x80000000 ? (v >>> 1) ^ -(v & 1) : v % 2 ? -(v + 1) / 2 : v / 2; };
    r.u8 = () => bytes[r.p++];
    return r;
  };
  const h = reader(0);
  const head = h.u8(), water = head & WATER, links = head & LINKS;
  if (head & KEYSETS) throw new Error("goblin: a tile in key sets: no build since #786 writes them (#785)");
  // (Lazy: where each string is, decoded when read.)
  const nStrings = h.uv();
  const strings = lazy ? null : new Array(nStrings);
  const at = lazy ? new Uint32Array(2 * nStrings) : null;
  for (let i = 0; i < nStrings; i++) {
    const k = h.uv();
    if (lazy) { at[2 * i] = h.p; at[2 * i + 1] = h.p + k; } else strings[i] = DEC.decode(bytes.subarray(h.p, h.p + k));
    h.p += k;
  }
  const st = lazy ? new Strings(bytes, at) : null;
  const str = lazy ? (i) => st.get(i) : (i) => strings[i];
  const sets = new Array(h.uv());
  const numbers = new Array(sets.length).fill(0); // (how many values each set leaves to its records)
  const objs = lazy ? null : new Array(sets.length).fill(null); // (not lazy: a set's tags, made once)
  for (let i = 0; i < sets.length; i++) {
    const k = h.uv();
    const kv = new Array(2 * k);
    for (let j = 0; j < k; j++) {
      const key = h.uv(), v = h.uv();
      kv[2 * j] = lazy ? key : strings[key];
      kv[2 * j + 1] = lazy ? v : v ? strings[v - 1] : null;
      if (!v) numbers[i]++;
    }
    sets[i] = kv;
  }
  const shown = keep?.keys || null;
  const count = h.uv();
  const lengths = STREAMS.map(() => h.uv());
  if (links) h.uv(); // (the links stream's length: it comes last)
  const S = {};
  let start = h.p;
  STREAMS.forEach((k, i) => { S[k] = reader(start); start += lengths[i]; });
  const L = links ? reader(start) : null;
  let lastPa = 0, lastNode = 0;
  const { flags, ids, vals, pts, boxes, shape, coords, members } = S;
  const out = keep ? [] : new Array(count);
  const SKIPPED = {}; // (a record not kept: what's read for it, thrown away)
  const lastId = [0, 0, 0];
  let px = 0, py = 0, cx = 0, cy = 0;
  let w, s, e, n, first; // while reading a record's shape: its box, and whether it has a coordinate yet
  // skipping: a record not kept, its shape read past (its coordinates still summed, as
  // the next ones are from them), nothing made.
  let skipping = false;
  const coord = () => {
    cx += coords.sv(); cy += coords.sv();
    return placed();
  };
  // (A coarse line's: from the last, on the coarse grid.)
  const coarse = () => {
    cx = COARSE * (toCoarse(cx) + coords.sv()); cy = COARSE * (toCoarse(cy) + coords.sv());
    return placed();
  };
  const placed = () => {
    if (first) { first = false; px = cx; py = cy; }
    if (skipping) return null;
    if (cx < w) w = cx; if (cx > e) e = cx; if (cy < s) s = cy; if (cy > n) n = cy;
    return fromCell(cx, cy);
  };
  const corners = (c) => { for (const p of c) { const [x, y] = toCell(p); if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; } return c; };
  const line = () => {
    const u = shape.uv(), closed = u & 1, k = Math.floor(u / 8);
    if (u & 4) {
      const angle = shape.uv(), mostly = u & 2;
      const head = [];
      if (mostly) { head.push(shape.uv()); for (let i = 0, nf = Math.floor(head[0] / 2); i < nf; i++) head.push(shape.uv()); }
      coord();
      const rx = coords.sv(), ry = coords.sv();
      const m = mostly ? k - 1 + Math.floor(head[0] / 2) : k - 2, d = new Array(m);
      for (let i = 0; i < m; i++) d[i] = coords.sv();
      if (skipping) return null;
      const f = fromEighth(cx * EIGHTH + rx, cy * EIGHTH + ry);
      return corners(mostly ? mostlyRing(f, angle, k, head, d) : squareCorners(f, angle, d, STEP11));
    }
    const point = u & 2 ? coarse : coord;
    if (skipping) { for (let i = 0; i < k; i++) point(); return null; }
    const c = new Array(closed ? k + 1 : k);
    for (let i = 0; i < k; i++) c[i] = point();
    if (closed) c[k] = [c[0][0], c[0][1]];
    return c;
  };
  const geom = () => {
    const type = GEOMS[shape.u8()];
    switch (type) {
      case "Point": return { type, coordinates: coord() };
      case "LineString": case "MultiPoint": return { type, coordinates: line() };
      case "Polygon": case "MultiLineString": { const k = shape.uv(), c = new Array(k); for (let i = 0; i < k; i++) c[i] = line(); return { type, coordinates: c }; }
      case "MultiPolygon": { const k = shape.uv(), c = new Array(k); for (let i = 0; i < k; i++) { const j = shape.uv(), rings = new Array(j); for (let r = 0; r < j; r++) rings[r] = line(); c[i] = rings; } return { type, coordinates: c }; }
      case "GeometryCollection": { const k = shape.uv(), g = new Array(k); for (let i = 0; i < k; i++) g[i] = geom(); return { type, geometries: g }; }
    }
    throw new Error(`goblin: geometry type ${type}`);
  };
  for (let i = 0; i < count; i++) {
    const f = flags.u8(), t = f & 3;
    const id = (lastId[t] += ids.sv());
    const si = S.sets.uv(), set = sets[si];
    let nums = null;
    if (numbers[si]) { nums = new Array(numbers[si]); for (let j = 0; j < nums.length; j++) nums[j] = String(vals.uv()); }
    let r;
    if (lazy) {
      r = new Lazy(TYPES[t], id, set, nums, st, si);
      skipping = !!keep && !keep(tagsFor(r, shown), TYPES[t], id);
    } else {
      // (A set with no numbers: one object for all its records.)
      const tags = nums ? objectOf(set, nums) : (objs[si] ??= objectOf(set, null));
      skipping = !!keep && !keep(tags, TYPES[t], id);
      r = { t: TYPES[t], id, tags };
    }
    if (skipping) r = SKIPPED;
    if (f & 32) {
      w = s = Infinity; e = n = -Infinity; first = true;
      r.g = geom();
      first = false;
      if (w <= e) r.b = [...fromCell(w, s), ...fromCell(e, n)];
    } else {
      px += pts.sv(); py += pts.sv();
      cx = px; cy = py;
      if (!skipping) r.p = fromCell(px, py);
      if (f & 4) { const bw = boxes.sv(), bs = boxes.sv(), be = boxes.sv(), bn = boxes.sv(); if (!skipping) r.b = [...fromCell(px - bw, py - bs), ...fromCell(px + be, py + bn)]; }
    }
    const tl = (f >> 3) & 3;
    if (tl === 3) r.pt = boxes.uv();
    else if (tl) r.tl = tl === 2 ? "blob" : true;
    if (water && tl === 1) {
      const v = boxes.uv();
      if (v) {
        r.wz = 6 + ((v - 1) % 9);
        const sz = Math.floor((v - 1) / 9);
        if (sz) { if (sz % 2) r.ca = (sz - 1) / 2; else r.cl = (sz - 2) / 2; }
      }
    }
    if (f & 64) r.o = geom();
    if (f & 128) {
      const k = members.uv();
      if (skipping) for (let j = 0; j < k; j++) { members.uv(); members.sv(); }
      else {
        const m = new Array(k);
        let last = 0;
        for (let j = 0; j < k; j++) { const tr = members.uv(); last += members.sv(); m[j] = [TYPES[tr % 3], last, str(Math.floor(tr / 3))]; }
        r.m = m;
      }
    }
    if (links) {
      const np = L.uv();
      if (np) { const pa = new Array(np); for (let j = 0; j < np; j++) pa[j] = (lastPa += L.sv()); if (!skipping) r.pa = pa; }
      if (t === 1) {
        const nj = L.uv();
        if (nj) { const jn = new Array(nj); let li = 0; for (let j = 0; j < nj; j++) { li += L.uv(); jn[j] = [li, (lastNode += L.sv())]; } if (!skipping) r.j = jn; }
      }
    }
    if (keep) { if (!skipping) out.push(r); } else out[i] = r;
  }
  // (Kept, how many there were: what share of the chunk they are, for a cache's estimate.)
  if (keep) Object.defineProperty(out, "of", { value: count });
  return out;
}
