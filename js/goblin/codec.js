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
//           4, square; 4 and 2, mostly square (below).
//   coords  each point from the last written, label points too (zigzag x, y); a record
//           with a shape takes its box from it
//   members each's type + 3 × its role (a string), and its ID from the last member's
//   links   its count of parents (pa) and each's ID from the last parent's in the tile
//           (zigzag); a way's then its count of junctions (j), each one's index from its
//           last junction's (or 0), and its node's ID from the last junction's node's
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

const TYPES = ["n", "w", "r"];
const GEOMS = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"];

// The tile grid: a point's cell, and a cell's point (tools/goblin-rs geometry.rs
// cell and from_cell, to the bit); and to an eighth of one (a square ring's first corner).
const MAP_WIDTH = 4294967294.9999;
export const CELL = 64, EIGHTH = 8;
const gx = (lon) => (lon * MAP_WIDTH) / 360;
const gy = (lat) => (Math.log(Math.tan(((lat + 90) * Math.PI) / 360)) * MAP_WIDTH) / (Math.PI * 2);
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
function objectOf(kv, nums) {
  const t = {};
  for (let j = 0, k = 0; j < kv.length; j += 2) t[kv[j]] = kv[j + 1] ?? nums[k++];
  return t;
}
const DEC = new TextDecoder();

// A stream of a tile's bytes from `start`: its varints (uv, sv) and bytes (u8), at r.p.
const reader = (bytes, start) => {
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

// A tile's shapes: read from its shape and coordinates streams, the coordinates each the
// last's plus a step (cx, cy; px, py the first of the last shape's, a point record's start).
// skipping: read past, nothing made (a record not kept: its coordinates still summed, as
// the next ones are from them). measuring: read past as skipping, but its box summed (w, s,
// e, n): a record scanTile keeps, its shape made only when it's asked for (Lazy).
class Shapes {
  constructor(shape, coords) {
    this.shape = shape; this.coords = coords;
    this.cx = 0; this.cy = 0; this.px = 0; this.py = 0;
    this.w = Infinity; this.s = Infinity; this.e = -Infinity; this.n = -Infinity;
    this.first = false; this.skipping = false; this.measuring = false;
  }
  start() { this.w = this.s = Infinity; this.e = this.n = -Infinity; this.first = true; }
  coord() {
    this.cx += this.coords.sv(); this.cy += this.coords.sv();
    const cx = this.cx, cy = this.cy;
    if (this.first) { this.first = false; this.px = cx; this.py = cy; }
    if (this.skipping && !this.measuring) return null;
    if (cx < this.w) this.w = cx; if (cx > this.e) this.e = cx; if (cy < this.s) this.s = cy; if (cy > this.n) this.n = cy;
    return this.skipping ? null : fromCell(cx, cy);
  }
  corners(c) {
    for (const p of c) { const [x, y] = toCell(p); if (x < this.w) this.w = x; if (x > this.e) this.e = x; if (y < this.s) this.s = y; if (y > this.n) this.n = y; }
    return c;
  }
  line() {
    const shape = this.shape, coords = this.coords;
    const u = shape.uv(), closed = u & 1, k = Math.floor(u / 8);
    if (u & 4) {
      const angle = shape.uv(), mostly = u & 2;
      const head = [];
      if (mostly) { head.push(shape.uv()); for (let i = 0, nf = Math.floor(head[0] / 2); i < nf; i++) head.push(shape.uv()); }
      this.coord();
      const rx = coords.sv(), ry = coords.sv();
      const m = mostly ? k - 1 + Math.floor(head[0] / 2) : k - 2, d = new Array(m);
      for (let i = 0; i < m; i++) d[i] = coords.sv();
      if (this.skipping && !this.measuring) return null;
      const f = fromEighth(this.cx * EIGHTH + rx, this.cy * EIGHTH + ry);
      const c = this.corners(mostly ? mostlyRing(f, angle, k, head, d) : squareCorners(f, angle, d, STEP11));
      return this.skipping ? null : c;
    }
    if (this.skipping) { for (let i = 0; i < k; i++) this.coord(); return null; }
    const c = new Array(closed ? k + 1 : k);
    for (let i = 0; i < k; i++) c[i] = this.coord();
    if (closed) c[k] = [c[0][0], c[0][1]];
    return c;
  }
  geom() {
    const shape = this.shape;
    const type = GEOMS[shape.u8()];
    switch (type) {
      case "Point": return { type, coordinates: this.coord() };
      case "LineString": case "MultiPoint": return { type, coordinates: this.line() };
      case "Polygon": case "MultiLineString": { const k = shape.uv(), c = new Array(k); for (let i = 0; i < k; i++) c[i] = this.line(); return { type, coordinates: c }; }
      case "MultiPolygon": { const k = shape.uv(), c = new Array(k); for (let i = 0; i < k; i++) { const j = shape.uv(), rings = new Array(j); for (let r = 0; r < j; r++) rings[r] = this.line(); c[i] = rings; } return { type, coordinates: c }; }
      case "GeometryCollection": { const k = shape.uv(), g = new Array(k); for (let i = 0; i < k; i++) g[i] = this.geom(); return { type, geometries: g }; }
    }
    throw new Error(`goblin: geometry type ${type}`);
  }
}

// A tile's head: its strings (where each is: at, two numbers a string), its tag sets (kv:
// [key, value, …] as strings' numbers, a value's + 1, 0 a number; setAt: where each set's
// starts in it, and its end), how many records, and its streams.
function headOf(bytes) {
  const h = reader(bytes, 0);
  const head = h.u8(), water = head & WATER, links = head & LINKS;
  if (head & KEYSETS) throw new Error("goblin: a tile in key sets: no build since #786 writes them (#785)");
  const nStrings = h.uv();
  const at = new Uint32Array(2 * nStrings);
  for (let i = 0; i < nStrings; i++) { const k = h.uv(); at[2 * i] = h.p; at[2 * i + 1] = h.p + k; h.p += k; }
  const nSets = h.uv();
  const setAt = new Uint32Array(nSets + 1), numbers = new Uint16Array(nSets);
  const kvs = [];
  for (let i = 0; i < nSets; i++) {
    setAt[i] = kvs.length;
    const k = h.uv();
    for (let j = 0; j < k; j++) { const key = h.uv(), v = h.uv(); kvs.push(key, v); if (!v) numbers[i]++; }
  }
  setAt[nSets] = kvs.length;
  const count = h.uv();
  const lengths = STREAMS.map(() => h.uv());
  if (links) h.uv(); // (the links stream's length: it comes last)
  const starts = {};
  let start = h.p;
  STREAMS.forEach((k, i) => { starts[k] = start; start += lengths[i]; });
  return { water, links, at, kv: Uint32Array.from(kvs), setAt, numbers, count, starts, linksAt: start };
}

/** A tile's (or chunk's) records. keep(tags, type, id): if given, only the records it
 *  keeps, the others' shapes read past without being made (most of a query's, #344);
 *  with keep.keys, the keys it reads, it's shown only those.
 *  lazy: records as Lazy, their tags and shapes made only when asked for (#842, #999):
 *  recordsOf(scanTile(…)), as a pool of workers may scan them (js/goblin/tilescan.js). */
export function decodeTile(bytes, keep = null, { lazy = false } = {}) {
  if (lazy) return recordsOf(scanTile(bytes, keep), bytes);
  const { water, links, at, kv, setAt, numbers, count, starts, linksAt } = headOf(bytes);
  const strings = new Array(at.length / 2);
  for (let i = 0; i < strings.length; i++) strings[i] = DEC.decode(bytes.subarray(at[2 * i], at[2 * i + 1]));
  const sets = new Array(numbers.length);
  for (let i = 0; i < sets.length; i++) {
    const set = new Array(setAt[i + 1] - setAt[i]);
    for (let j = setAt[i], q = 0; j < setAt[i + 1]; j += 2, q += 2) { set[q] = strings[kv[j]]; set[q + 1] = kv[j + 1] ? strings[kv[j + 1] - 1] : null; }
    sets[i] = set;
  }
  const objs = new Array(sets.length).fill(null); // (a set's tags, made once)
  const S = {};
  for (const k of STREAMS) S[k] = reader(bytes, starts[k]);
  const L = links ? reader(bytes, linksAt) : null;
  const sh = new Shapes(S.shape, S.coords);
  let lastPa = 0, lastNode = 0;
  const { flags, ids, vals, pts, boxes, members } = S;
  const out = keep ? [] : new Array(count);
  const SKIPPED = {}; // (a record not kept: what's read for it, thrown away)
  const lastId = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const f = flags.u8(), t = f & 3;
    const id = (lastId[t] += ids.sv());
    const si = S.sets.uv(), set = sets[si];
    let nums = null;
    if (numbers[si]) { nums = new Array(numbers[si]); for (let j = 0; j < nums.length; j++) nums[j] = String(vals.uv()); }
    // (A set with no numbers: one object for all its records.)
    const tags = nums ? objectOf(set, nums) : (objs[si] ??= objectOf(set, null));
    const skipping = !!keep && !keep(tags, TYPES[t], id);
    let r = skipping ? SKIPPED : { t: TYPES[t], id, tags };
    sh.skipping = skipping;
    if (f & 32) {
      sh.start();
      r.g = sh.geom();
      sh.first = false;
      if (sh.w <= sh.e) r.b = [...fromCell(sh.w, sh.s), ...fromCell(sh.e, sh.n)];
    } else {
      sh.px += pts.sv(); sh.py += pts.sv();
      sh.cx = sh.px; sh.cy = sh.py;
      if (!skipping) r.p = fromCell(sh.px, sh.py);
      if (f & 4) { const bw = boxes.sv(), bs = boxes.sv(), be = boxes.sv(), bn = boxes.sv(); if (!skipping) r.b = [...fromCell(sh.px - bw, sh.py - bs), ...fromCell(sh.px + be, sh.py + bn)]; }
    }
    const tl = (f >> 3) & 3;
    if (tl === 3) r.pt = boxes.uv();
    else if (tl) r.tl = tl === 2 ? "blob" : true;
    if (water && tl === 1) {
      const v = boxes.uv();
      if (v) waterOf(r, v);
    }
    if (f & 64) r.o = sh.geom();
    if (f & 128) {
      const k = members.uv();
      if (skipping) for (let j = 0; j < k; j++) { members.uv(); members.sv(); }
      else r.m = membersAt(members, k, (q) => strings[q]);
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
// A lake's zoom, and its area or length (boxes' number v), on a record.
function waterOf(r, v) {
  r.wz = 6 + ((v - 1) % 9);
  const sz = Math.floor((v - 1) / 9);
  if (sz) { if (sz % 2) r.ca = (sz - 1) / 2; else r.cl = (sz - 2) / 2; }
}
// A relation's k members, [type, id, role] each, from the members stream.
function membersAt(members, k, str) {
  const m = new Array(k);
  let last = 0;
  for (let j = 0; j < k; j++) { const tr = members.uv(); last += members.sv(); m[j] = [TYPES[tr % 3], last, str(Math.floor(tr / 3))]; }
  return m;
}

// ---------- scanning: kept records as numbers (#999) ----------
// What scanTile says of each record it keeps, F numbers in its recs: its type and id, its
// tag set and where its numbers start (in nums), its point and box (NaN: none), where its
// shape and outline are in the streams and the coordinates then (NaN: none), where its
// members are, its links and what they're summed from, and its tl and boxes' number.
const F = 24;
const R_T = 0, R_ID = 1, R_SET = 2, R_NUMS = 3, R_P = 4, R_B = 6, R_G = 10, R_O = 14, R_M = 18, R_L = 19, R_PA = 20, R_NODE = 21, R_TL = 22, R_V = 23;
// A record's tags as a keep sees them: only keys' (its filter's), or all.
function shownTags(st, kv, a, z, nums, n0, keys) {
  const t = {};
  if (keys) {
    for (const key of keys) {
      for (let j = a, k = n0; j < z; j += 2) {
        const v = kv[j + 1];
        if (st.get(kv[j]) === key) { t[key] = v ? st.get(v - 1) : String(nums[k]); break; }
        if (!v) k++;
      }
    }
    return t;
  }
  for (let j = a, k = n0; j < z; j += 2) { const v = kv[j + 1]; t[st.get(kv[j])] = v ? st.get(v - 1) : String(nums[k++]); }
  return t;
}
/** A tile's records `keep` keeps, as numbers (transferable: a worker's, js/goblin/tilescan.js):
 *  { n, of, recs: Float64Array(n * F), nums: Float64Array, head }, head the tile's (headOf).
 *  Their shapes are read past, their boxes measured; recordsOf makes them records. */
export function scanTile(bytes, keep = null) {
  const head = headOf(bytes);
  const { water, links, kv, setAt, numbers, count, starts, linksAt } = head;
  const st = new Strings(bytes, head.at);
  const shown = keep?.keys || null;
  const S = {};
  for (const k of STREAMS) S[k] = reader(bytes, starts[k]);
  const L = links ? reader(bytes, linksAt) : null;
  const sh = new Shapes(S.shape, S.coords);
  const { flags, ids, vals, pts, boxes, members } = S;
  let recs = new Float64Array(F * Math.min(count, 64)), nums = new Float64Array(64), n = 0, nn = 0;
  const lastId = [0, 0, 0];
  let lastPa = 0, lastNode = 0;
  const mark = (o, on) => {
    if (!on) { recs[o] = recs[o + 1] = recs[o + 2] = recs[o + 3] = NaN; return; }
    recs[o] = S.shape.p; recs[o + 1] = S.coords.p; recs[o + 2] = sh.cx; recs[o + 3] = sh.cy;
  };
  for (let i = 0; i < count; i++) {
    const f = flags.u8(), t = f & 3;
    const id = (lastId[t] += ids.sv());
    const si = S.sets.uv(), k = numbers[si];
    const n0 = nn;
    if (k) {
      if (nn + k > nums.length) { const m = new Float64Array(Math.max(2 * nums.length, nn + k)); m.set(nums); nums = m; }
      for (let j = 0; j < k; j++) nums[nn++] = vals.uv();
    }
    const kept = !keep || keep(shownTags(st, kv, setAt[si], setAt[si + 1], nums, n0, shown), TYPES[t], id);
    if (!kept) nn = n0;
    if (kept && F * (n + 1) > recs.length) { const m = new Float64Array(2 * recs.length); m.set(recs); recs = m; }
    const o = F * n;
    sh.skipping = true; sh.measuring = kept;
    if (kept) { recs[o + R_T] = t; recs[o + R_ID] = id; recs[o + R_SET] = si; recs[o + R_NUMS] = n0; recs[o + R_P] = recs[o + R_P + 1] = NaN; for (let j = 0; j < 4; j++) recs[o + R_B + j] = NaN; }
    if (f & 32) {
      if (kept) mark(o + R_G, true);
      sh.start();
      sh.geom();
      sh.first = false;
      if (kept && sh.w <= sh.e) { const a = fromCell(sh.w, sh.s), b = fromCell(sh.e, sh.n); recs[o + R_B] = a[0]; recs[o + R_B + 1] = a[1]; recs[o + R_B + 2] = b[0]; recs[o + R_B + 3] = b[1]; }
    } else {
      if (kept) mark(o + R_G, false);
      sh.px += pts.sv(); sh.py += pts.sv();
      sh.cx = sh.px; sh.cy = sh.py;
      if (kept) { const p = fromCell(sh.px, sh.py); recs[o + R_P] = p[0]; recs[o + R_P + 1] = p[1]; }
      if (f & 4) {
        const bw = boxes.sv(), bs = boxes.sv(), be = boxes.sv(), bn = boxes.sv();
        if (kept) { const a = fromCell(sh.px - bw, sh.py - bs), b = fromCell(sh.px + be, sh.py + bn); recs[o + R_B] = a[0]; recs[o + R_B + 1] = a[1]; recs[o + R_B + 2] = b[0]; recs[o + R_B + 3] = b[1]; }
      }
    }
    const tl = (f >> 3) & 3;
    let v = NaN;
    if (tl === 3) v = boxes.uv();
    else if (water && tl === 1) v = boxes.uv();
    if (f & 64) { if (kept) mark(o + R_O, true); sh.measuring = false; sh.geom(); } else if (kept) mark(o + R_O, false);
    if (kept) { recs[o + R_TL] = tl; recs[o + R_V] = v; recs[o + R_M] = f & 128 ? members.p : NaN; recs[o + R_L] = links ? L.p : NaN; recs[o + R_PA] = lastPa; recs[o + R_NODE] = lastNode; }
    if (f & 128) { const km = members.uv(); for (let j = 0; j < km; j++) { members.uv(); members.sv(); } }
    if (links) {
      const np = L.uv();
      for (let j = 0; j < np; j++) lastPa += L.sv();
      if (t === 1) { const nj = L.uv(); for (let j = 0; j < nj; j++) { L.uv(); lastNode += L.sv(); } }
    }
    if (kept) n++;
  }
  sh.skipping = sh.measuring = false;
  return { n, of: count, recs: recs.subarray(0, F * n), nums: nums.subarray(0, nn), head };
}

// (A tile's strings, decoded when first read, and its sets' tags once made, for those with
// no numbers: the same object for all their records, as a whole decode has it.)
class Strings {
  constructor(bytes, at) { this.bytes = bytes; this.at = at; this.got = new Array(at.length / 2); this.objs = []; }
  get(i) { return (this.got[i] ??= DEC.decode(this.bytes.subarray(this.at[2 * i], this.at[2 * i + 1]))); }
}
// What a scanned tile's records share: its bytes, strings, sets and numbers, and its
// streams, to read a shape, members or links from where they are.
class Scanned {
  constructor(bytes, scan) {
    const { head } = scan;
    this.bytes = bytes; this.head = head; this.recs = scan.recs; this.nums = scan.nums;
    this.st = new Strings(bytes, head.at);
  }
  tags(si, n0) {
    const { kv, setAt, numbers } = this.head;
    if (!numbers[si] && this.st.objs[si]) return this.st.objs[si];
    const t = {};
    for (let j = setAt[si], k = n0; j < setAt[si + 1]; j += 2) { const v = kv[j + 1]; t[this.st.get(kv[j])] = v ? this.st.get(v - 1) : String(this.nums[k++]); }
    if (!numbers[si]) this.st.objs[si] = t;
    return t;
  }
  tag(si, n0, key) {
    const { kv, setAt } = this.head;
    for (let j = setAt[si], k = n0; j < setAt[si + 1]; j += 2) {
      const v = kv[j + 1];
      if (this.st.get(kv[j]) === key) return v ? this.st.get(v - 1) : String(this.nums[k]);
      if (!v) k++;
    }
    return undefined;
  }
  geomAt(o) {
    const r = this.recs;
    const sh = new Shapes(reader(this.bytes, r[o]), reader(this.bytes, r[o + 1]));
    sh.cx = r[o + 2]; sh.cy = r[o + 3];
    return sh.geom();
  }
  membersAt(o) {
    const m = reader(this.bytes, this.recs[o + R_M]);
    return membersAt(m, m.uv(), (q) => this.st.get(q));
  }
  linksAt(o, t) {
    const L = reader(this.bytes, this.recs[o + R_L]);
    let lastPa = this.recs[o + R_PA], lastNode = this.recs[o + R_NODE];
    let pa, j;
    const np = L.uv();
    if (np) { pa = new Array(np); for (let q = 0; q < np; q++) pa[q] = (lastPa += L.sv()); }
    if (t === 1) {
      const nj = L.uv();
      if (nj) { j = new Array(nj); let li = 0; for (let q = 0; q < nj; q++) { li += L.uv(); j[q] = [li, (lastNode += L.sv())]; } }
    }
    return { pa, j };
  }
}
/** A scanned tile's records (scanTile's, here or a worker's, of these bytes), as Lazy. */
export function recordsOf(scan, bytes) {
  const tile = new Scanned(bytes, scan);
  const out = new Array(scan.n);
  for (let i = 0; i < scan.n; i++) out[i] = new Lazy(tile, F * i);
  Object.defineProperty(out, "of", { value: scan.of });
  return out;
}
const UNSET = Symbol("unset");
/** A record whose tags, point, box, shape, outline, members and links are made only when
 *  asked for (decodeTile's lazy, recordsOf), from its tile's numbers (scanTile's). A query's
 *  tiles hold many more than its box: their boxes known, the rest not made (#842, #999). */
export class Lazy {
  constructor(tile, at) {
    this.tile = tile; this.at = at; this.own = null;
    this.t = TYPES[tile.recs[at + R_T]]; this.id = tile.recs[at + R_ID];
    this._p = UNSET; this._b = UNSET; this._g = UNSET; this._o = UNSET; this._m = UNSET; this._links = null;
  }
  get tags() { return (this.own ??= this.tile.tags(this.tile.recs[this.at + R_SET], this.tile.recs[this.at + R_NUMS])); }
  set tags(v) { this.own = v; }
  get p() {
    if (this._p === UNSET) { const r = this.tile.recs, o = this.at + R_P; this._p = Number.isNaN(r[o]) ? undefined : [r[o], r[o + 1]]; }
    return this._p;
  }
  set p(v) { this._p = v; }
  get b() {
    if (this._b === UNSET) { const r = this.tile.recs, o = this.at + R_B; this._b = Number.isNaN(r[o]) ? undefined : [r[o], r[o + 1], r[o + 2], r[o + 3]]; }
    return this._b;
  }
  set b(v) { this._b = v; }
  get g() { if (this._g === UNSET) this._g = Number.isNaN(this.tile.recs[this.at + R_G]) ? undefined : this.tile.geomAt(this.at + R_G); return this._g; }
  set g(v) { this._g = v; }
  get o() { if (this._o === UNSET) this._o = Number.isNaN(this.tile.recs[this.at + R_O]) ? undefined : this.tile.geomAt(this.at + R_O); return this._o; }
  set o(v) { this._o = v; }
  get m() { if (this._m === UNSET) this._m = Number.isNaN(this.tile.recs[this.at + R_M]) ? undefined : this.tile.membersAt(this.at); return this._m; }
  set m(v) { this._m = v; }
  get pa() { return this.linked().pa; }
  get j() { return this.linked().j; }
  linked() { return (this._links ??= Number.isNaN(this.tile.recs[this.at + R_L]) ? {} : this.tile.linksAt(this.at, this.tile.recs[this.at + R_T])); }
  get pt() { const r = this.tile.recs; return r[this.at + R_TL] === 3 ? r[this.at + R_V] : undefined; }
  get tl() { const tl = this.tile.recs[this.at + R_TL]; return tl === 2 ? "blob" : tl === 1 ? true : undefined; }
  get wz() { return this.water().wz; }
  get ca() { return this.water().ca; }
  get cl() { return this.water().cl; }
  water() { const r = this.tile.recs, v = r[this.at + R_V]; const w = {}; if (this.tile.head.water && r[this.at + R_TL] === 1 && v) waterOf(w, v); return w; }
}
/** A record's tag (undefined: none), its tags made or not. */
export function tagOf(r, key) {
  if (!(r instanceof Lazy) || r.own) return r.tags[key];
  return r.tile.tag(r.tile.recs[r.at + R_SET], r.tile.recs[r.at + R_NUMS], key);
}
/** Its tags, or (keys given, its tags not yet made) an object of only those it has. */
export function tagsFor(r, keys) {
  if (!keys || !(r instanceof Lazy) || r.own) return r.tags;
  const t = {};
  for (const k of keys) { const v = tagOf(r, k); if (v !== undefined) t[k] = v; }
  return t;
}
