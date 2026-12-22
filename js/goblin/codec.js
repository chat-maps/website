// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar's binary tile format ("goblin-1"), gzipped on top. A tile is a
// list of records, as goblin-rs makes them and js/goblin/index.js reads them:
//   { t: "n"|"w"|"r", id, tags, p: [lon, lat], b?: [w, s, e, n], tl?: true|"blob",
//     g?: geometry, o?: coarse geometry, m?: [[t, id, role], …], pt?, wz?, ca?, cl? }
// Encoded:
//   strings   every key, value and role, most used first (small numbers for common ones)
//   tag sets  each distinct set once (thousands of buildings are just building=yes)
//   records   in order: flags, id (delta from the last of its type), its tag set,
//             p (delta from the last p), b (from p), geometry, members
// Coordinates are whole numbers of 1e-5° (~1 m), the builder's own rounding; within a
// line, each point is a delta from the last.
//
// Version 2 (goblin-3: encodeTile(records, 2), decodeTile(bytes, 2)) is the same, but
// for two things. Each field is its own stream, one after another (flags, ids, tag
// sets, points, boxes, shapes, coordinates, members), so that like sits with like for
// gzip. And a record with a shape (g) stores neither its label point nor its box: the
// reader needs a point only for a record with nothing to draw, and works the box out
// from the shape (stored(r) is a record as version 2 gives it back).
//
// Version 3 (goblin-4) is version 2 and two more things, both lossless. A line that
// ends where it starts (every ring) leaves its last point out, with a bit in its
// count to say so. And a chunk can keep, in place of whole tag sets, each distinct set
// of keys once and every record's values (an address's number and street are seldom
// another's): a first byte says which (KEYSETS), and goblin-rs themed keeps
// whichever is smaller once gzipped.
//
// Version 4 (goblin-5) is version 3, and a line whose points are all on the 2-unit
// grid (~2 m: tools/goblin/grid.mjs puts most there) keeps its deltas after the
// first in 2-unit steps, with another bit in its count to say so; and a chunk whose
// label points are all on that grid (EVEN_POINTS, in the first byte) keeps theirs so
// too. Lossless still: whatever isn't on the grid is kept as it is.
//
// Version 5 (goblin-6) is version 4, and a building's ring can be "square": all its
// corners right angles (tools/goblin/square.mjs fits it). A line's count is then k * 8
// + square * 4 + coarse * 2 + closed, and a square ring (closed too) of k corners keeps:
// its first corner as any first coordinate (in the coordinates, the delta from the
// last); its angle, 0 to 89 whole degrees anticlockwise from east, in the shapes; then
// in the coordinates k - 2 zigzag numbers. Its walls W0, W1, … W(k-1) go round by turns
// along the angle (W0, W2, …) and across it (W1, W3, …), and its corners are where each
// meets the next: the first W0 and W1, the last W(k-1) and W0. Each number, for W2 to
// W(k-1), is where that wall is (in 0.5 m steps, square to it) from the wall two before;
// where W0 and W1 are is the first corner's, and the way back to them is left out. Turned
// by -angle, then, W0 is y = 0, W1 x = 0, W2 y = 0.5 * the first number, and so on
// (squareRing). After the ring, the next coordinate is a delta from its first corner.
// A record's box takes in its corners rounded to 1e-5° (as stored() works it out).
// Metres to degrees: 111195 m a degree of latitude, times cos(latitude) of longitude,
// at the first corner's latitude; Math.cos and Math.sin (tools/goblin-rs, the same).
// (goblin-rs keeps a record's square rings' numbers in its `sq`: one per
// line of its g, in the order they're written here: [angle, ...numbers], whose
// coordinates are squareRing's, or else 0 or 1 (1: left off tools/goblin/grid.mjs's
// grid), written as any line.)
//
// Version 6 (goblin-7) is version 5, and a record can be a building to be drawn from the
// basemap's tiles, found by its point (r.pt: tools/goblin/tilepoint.mjs, issue #227): its
// flags' tl is 3, and after its point, in the boxes, its size (a whole number: its
// bigger side, rounded up to a power of two metres, as that power).
//
// Version 7 (goblin-8) is version 6, and a feature drawn from the tiles by its ID can say
// from which zoom the tiles' water layer has it (r.wz, 6 to 13: tools/goblin-rs predict-ids'
// waterFrom, issue #236), and its area (r.ca, areaCode). A chunk with any such record says
// so (WATER, in the first byte); then each record whose flags' tl is 1 has, after its box
// in the boxes, a whole number: 0, none; else 1 + (wz - 6) + 8 * (ca + 1, or 0 if none).
//
// Version 8 (goblin-9) is version 7, and two more things. First, wz can be 14 too: a wood,
// wetland or stream drawn from the tiles from 14, a dot before (issue #234), and its size
// its area (ca) or, a line's, its length (cl: areaCode of metres). The number is then
// 1 + (wz - 6) + 9 * s, s: 0, no size; 1 + 2 * ca; or 2 + 2 * cl. Second, a value that is
// a whole number written the one way (NUMBER: 0, or 1 to 15 digits without a leading 0;
// "007", "-3" and "1.5" are strings still) is kept as that number, not in the strings
// (nor counted there, for their order). With key sets, each value in the values is 2 *
// its string, or 2 * the number + 1. With whole tag sets, a pair's value is 0, a number,
// or 1 + its string; a tag set takes in all the numbers of a key as one (building:levels=3
// and =4 are the same set), and the values stream, empty before, has the numbers, record
// by record, in their tags' order. Read back, a number is its string again.
//
// Version 9 (goblin-11) is version 8, and a square ring's first corner is to 1e-6°, not
// 1e-5° (issue #330: on the 1e-5° grid, a 3 m fountain was half a metre off): after it in
// the coordinates (as ever, rounded to 1e-5°), two zigzag numbers, its lon and lat in
// 1e-6° from there (-5 to 5). The next coordinate is a delta
// from the 1e-5° one still. (Before version 9 a square ring's first corner must be on the
// 1e-5° grid.)
//
// Version 10 (goblin-12) is version 9, and a record can keep its parent relations' IDs
// (r.pa, sorted) and a network way its junctions (r.j: [index of its point in g's line or
// first ring, OSM node ID] each, issue #646). A chunk with any says so (LINKS, in the first
// byte), and has a tenth stream, after the members: each record's count of parents, then
// each one's ID from the last parent's in the chunk (zigzag); and a way's then its count of
// junctions, each one's index from its last junction's (or 0), and its node's ID from the
// last junction's node's in the chunk (zigzag).
//
// Version 11 (goblin-13) is version 10 on the tile grid: every coordinate (shapes', label
// points', boxes') is in whole cells of it, a cell 64 GeoDesk units (a z14 tile is 4096 of
// them a side, the basemap's own: ~0.6 m × cos(latitude)): toCell, fromCell. No line is
// coarse (bit 2 of its count) nor are label points (EVEN_POINTS). A square ring's first
// corner (the coordinate, as ever, rounded to a cell) has after it two zigzag numbers, its
// x and y in eighths of a cell from 8 × it (-4 to 4: fromEighth); its walls' numbers are in
// 0.1 m steps (STEP11), not 0.5 m. And a ring can be "mostly square" (bits 2 and 4 of its
// count both): square but for a few of its walls, the "free" ones, each a straight line
// between the walls either side. Its k corners go round from the end of a free wall, so its
// last wall, back to its first corner, is free, and left out. In the shapes: its angle (as a
// square ring's), then free walls but the last * 2 + the way of its first square wall (1:
// along the angle, 0: across), then for each free wall but the last, the walls since the
// one before (or the start) * 2 + the way of the square wall after it. In the coordinates:
// its first corner (as a square ring's, eighths and all), then each wall but the last: a
// square one, one zigzag number, where it goes along its way; a free one, two, along the
// angle and across it; all in 0.1 m steps, square walls taking turns along and across
// between free ones (mostlyRing). A record's box takes in a square or mostly-square ring's
// corners rounded to cells. (goblin-rs keeps a mostly-square ring's numbers in its sq as
// [-(angle + 1), head…, numbers…].)

import { lonFromX, latFromY } from "../gob/mercator.js";

// A themed pack's tiles' version, by its format (js/goblin/index.js reads them).
export const PACK_CODEC = { "goblin-2": 1, "goblin-3": 2, "goblin-4": 3, "goblin-5": 4, "goblin-6": 5, "goblin-7": 6, "goblin-8": 7, "goblin-9": 8, "goblin-10": 8, "goblin-11": 9, "goblin-12": 10, "goblin-13": 11, "goblin-14": 11 };
export const CODEC = 11, FORMAT = "goblin-14"; // what goblin-rs themed writes

const TYPES = ["n", "w", "r"];
const GEOMS = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"];
const Q = 1e5;
const q = (v) => Math.round(v * Q);

// The tile grid (version 11): a point's cell, and a cell's point (tools/goblin-rs geometry.rs
// cell and from_cell, to the bit); and to an eighth of one (a square ring's first corner).
const MAP_WIDTH = 4294967294.9999;
export const CELL = 64, EIGHTH = 8;
const gx = (lon) => (lon * MAP_WIDTH) / 360;
const gy = (lat) => (Math.log(Math.tan(((lat + 90) * Math.PI) / 360)) * MAP_WIDTH) / (Math.PI * 2);
export const toCell = ([lon, lat]) => [Math.round(gx(lon) / CELL), Math.round(gy(lat) / CELL)];
export const fromCell = (x, y) => [lonFromX(x * CELL), latFromY(y * CELL)];
export const toEighth = ([lon, lat]) => [Math.round(gx(lon) / EIGHTH), Math.round(gy(lat) / EIGHTH)];
export const fromEighth = (x, y) => [lonFromX(x * EIGHTH), latFromY(y * EIGHTH)];

// A square ring's corners (version 5), closed: from its first corner (x0, y0, in 1/unit
// degrees: 1e-5°, or version 9's 1e-6°), its angle (whole degrees) and its walls' numbers
// (above).
export const METRES = 111195, STEP = 0.5, FINE = 1e6, STEP11 = 0.1;
export function squareRing(x0, y0, angle, d, unit = Q) {
  return squareCorners([x0 / unit, y0 / unit], angle, d, STEP);
}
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
// A mostly-square ring's k corners, closed (version 11): from its first corner, its angle,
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

// A lake's area (r.ca, version 7): the smallest whole k >= 0 with 2^(k/16) >= m2, 2^(k/16)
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


const STREAMS = ["flags", "ids", "sets", "pts", "boxes", "shape", "coords", "members"];
const STREAMS3 = ["flags", "ids", "sets", "vals", "pts", "boxes", "shape", "coords", "members"];
const KEYSETS = 1, EVEN_POINTS = 2, WATER = 4, LINKS = 8;
const even = (v) => v % 2 === 0;
const down = (v) => 2 * Math.floor(v / 2); // the grid point a label point's delta is from (version 4)

// A value kept as a number (version 8).
const NUMBER = /^(0|[1-9][0-9]{0,14})$/;
// The strings and tag sets of a tile, most used first (all versions); nums: version 8's numbers.
function dictionary(records, nums = false) {
  const isNum = nums ? (v) => NUMBER.test(v) : () => false;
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
  // Key sets, most used first (version 3, KEYSETS).
  const keysUses = new Map();
  const keysKey = (t) => Object.keys(t).map((k) => sid.get(k)).join(",");
  for (const r of records) { const k = keysKey(r.tags); keysUses.set(k, (keysUses.get(k) || 0) + 1); }
  const keysets = [...keysUses.keys()].sort((a, b) => keysUses.get(b) - keysUses.get(a));
  const keysId = new Map(keysets.map((s, i) => [s, i]));
  return { strings, sid, isNum, nums, sets, setId, setKey, keysets, keysId, keysKey };
}

function writeDictionary(w, { strings, sets, keysets, nums }, keys = false) {
  const enc = new TextEncoder();
  w.uv(strings.length);
  for (const s of strings) { const b = enc.encode(s); w.uv(b.length); w.bytes(b); }
  if (keys) {
    w.uv(keysets.length);
    for (const s of keysets) { const ks = s ? s.split(",") : []; w.uv(ks.length); for (const k of ks) w.uv(+k); }
    return;
  }
  w.uv(sets.length);
  for (const s of sets) {
    const pairs = s ? s.split(";") : [];
    w.uv(pairs.length);
    for (const p of pairs) { const [k, v] = p.split(","); w.uv(+k); w.uv(!nums ? +v : v === "#" ? 0 : +v + 1); }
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
// A shape's box, in whole units, as decodeTile works it out.
function boxOf(g, version) {
  const v11 = version >= 11;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  eachCoord(g, (c) => { const [x, y] = v11 ? toCell(c) : [q(c[0]), q(c[1])]; if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; });
  if (!(w <= e)) return undefined;
  return v11 ? [...fromCell(w, s), ...fromCell(e, n)] : [w / Q, s / Q, e / Q, n / Q];
}

// A record as version 2 on give it back: with a shape, no point, and its shape's box.
export function stored(r, version = CODEC) {
  if (!r.g) return r;
  const { p, b, sq, ...out } = r;
  const box = boxOf(r.g, version);
  return box ? { ...out, b: box } : out;
}

// both (version 3 on): the tile with whole tag sets and with key sets, from one pass: { plain, keysets }.
function encodeColumns(records, version, { keysets = false, both = false } = {}) {
  const v3 = version >= 3, v4 = version >= 4, v5 = version >= 5, v6 = version >= 6, v7 = version >= 7, v8 = version >= 8, v9 = version >= 9, v11 = version >= 11, keys = v3 && keysets;
  if (both && !v3) throw new Error("goblin: both needs version 3 or later");
  const streams = v3 ? STREAMS3 : STREAMS;
  const qq = v11 ? toCell : (c) => [q(c[0]), q(c[1])]; // a point in whole units
  const evenPoints = v4 && !v11 && records.every((r) => r.g || (even(q(r.p[0])) && even(q(r.p[1]))));
  const water = records.some((r) => r.wz !== undefined);
  if (water && !v7) throw new Error("goblin: a lake's zoom (wz) needs version 7");
  if (!v8 && records.some((r) => r.wz === 14 || r.cl !== undefined)) throw new Error("goblin: a dot until zoom 14 (wz 14, cl) needs version 8");
  const links = records.some((r) => r.pa !== undefined || r.j !== undefined);
  if (links && version < 10) throw new Error("goblin: parents and junctions (pa, j) need version 10");
  const L = new Writer();
  let lastPa = 0, lastNode = 0;
  const dict = dictionary(records, v8);
  const { sid, isNum, setId, setKey, keysId, keysKey } = dict;
  const S = Object.fromEntries(streams.map((k) => [k, new Writer()]));
  const keySets = new Writer(); // (both: the sets stream with key sets)
  const nums = new Writer(); // (version 8, whole tag sets) the values stream: the numbers
  // A value in the values stream with key sets.
  const val = (v) => (!v8 ? sid.get(v) : isNum(v) ? +v * 2 + 1 : sid.get(v) * 2);
  const lastId = [0, 0, 0];
  let px = 0, py = 0; // the last label point (or, for a record without one, its shape's first coordinate)
  let cx = 0, cy = 0; // the coordinate the next is a delta from
  let first = false; // reading a record's shape, and no coordinate yet
  let sq = null, li = 0; // (version 5) the record's square rings, by line of its g
  const at = (X, Y) => {
    S.coords.sv(X - cx); S.coords.sv(Y - cy); cx = X; cy = Y;
    if (first) { first = false; px = X; py = Y; }
  };
  const coord = (c) => { const [X, Y] = qq(c); at(X, Y); };
  // (version 11) a square or mostly-square ring's first corner: its cell, then eighths
  const firstCorner = (c) => { const [X, Y] = toCell(c), [ex, ey] = toEighth(c); at(X, Y); S.coords.sv(ex - EIGHTH * X); S.coords.sv(ey - EIGHTH * Y); };
  const line = (pts) => {
    const square = sq && Array.isArray(sq[li]) ? sq[li] : null;
    li++;
    if (!v3) { S.shape.uv(pts.length); pts.forEach(coord); return; }
    if (v11 && square) {
      if (square[0] < 0) {
        // [-(angle + 1), head…, numbers…]: the head's first says how many follow it
        const nh = 1 + Math.floor(square[1] / 2);
        S.shape.uv((pts.length - 1) * 8 + 7);
        S.shape.uv(-square[0] - 1);
        for (let i = 1; i <= nh; i++) S.shape.uv(square[i]);
        firstCorner(pts[0]);
        for (let i = 1 + nh; i < square.length; i++) S.coords.sv(square[i]);
      } else {
        S.shape.uv((square.length + 1) * 8 + 5);
        S.shape.uv(square[0]);
        firstCorner(pts[0]);
        for (let i = 1; i < square.length; i++) S.coords.sv(square[i]);
      }
      return;
    }
    if (v5 && square) {
      S.shape.uv((square.length + 1) * 8 + 5);
      S.shape.uv(square[0]);
      const X = q(pts[0][0]), Y = q(pts[0][1]), rx = Math.round(pts[0][0] * FINE) - 10 * X, ry = Math.round(pts[0][1] * FINE) - 10 * Y;
      if (!v9 && (rx || ry)) throw new Error("goblin: a square ring's first corner off the 1e-5° grid needs version 9");
      at(X, Y);
      if (v9) { S.coords.sv(rx); S.coords.sv(ry); }
      for (let i = 1; i < square.length; i++) S.coords.sv(square[i]);
      return;
    }
    const n = pts.length, a = n && qq(pts[0]), z = n && qq(pts[n - 1]), closed = n > 1 && a[0] === z[0] && a[1] === z[1];
    const k = closed ? n - 1 : n;
    let coarse = v4 && !v11 && k > 1;
    for (let i = 0; coarse && i < k; i++) if (!even(q(pts[i][0])) || !even(q(pts[i][1]))) coarse = false;
    S.shape.uv(v5 ? k * 8 + (coarse ? 2 : 0) + (closed ? 1 : 0) : v4 ? k * 4 + (coarse ? 2 : 0) + (closed ? 1 : 0) : k * 2 + (closed ? 1 : 0));
    if (!coarse) { for (let i = 0; i < k; i++) coord(pts[i]); return; }
    coord(pts[0]);
    for (let i = 1; i < k; i++) { const X = q(pts[i][0]), Y = q(pts[i][1]); S.coords.sv((X - cx) / 2); S.coords.sv((Y - cy) / 2); cx = X; cy = Y; }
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
    if (tl === 3 && !v6) throw new Error("goblin: a building found by its point needs version 6");
    const hasB = r.b && !r.g;
    S.flags.u8(t | (hasB ? 4 : 0) | (tl << 3) | (r.g ? 32 : 0) | (r.o ? 64 : 0) | (r.m ? 128 : 0));
    S.ids.sv(r.id - lastId[t]); lastId[t] = r.id;
    if (both || !keys) S.sets.uv(setId.get(setKey(r.tags)));
    if (both) keySets.uv(keysId.get(keysKey(r.tags)));
    else if (keys) S.sets.uv(keysId.get(keysKey(r.tags)));
    if (both || keys) for (const k in r.tags) S.vals.uv(val(String(r.tags[k])));
    if (v8 && !keys) for (const k in r.tags) { const v = String(r.tags[k]); if (isNum(v)) nums.uv(+v); }
    if (!r.g) {
      const [X, Y] = qq(r.p);
      if (evenPoints) { S.pts.sv((X - down(px)) / 2); S.pts.sv((Y - down(py)) / 2); } else { S.pts.sv(X - px); S.pts.sv(Y - py); }
      px = cx = X; py = cy = Y;
      if (hasB) { const [bw, bs] = qq([r.b[0], r.b[1]]), [be, bn] = qq([r.b[2], r.b[3]]); S.boxes.sv(X - bw); S.boxes.sv(Y - bs); S.boxes.sv(be - X); S.boxes.sv(bn - Y); }
      if (tl === 3) S.boxes.uv(r.pt);
    } else {
      first = true; sq = r.sq || null; li = 0;
      geom(r.g);
      first = false; sq = null;
    }
    if (water && tl === 1) S.boxes.uv(r.wz === undefined ? 0 : v8 ? 1 + (r.wz - 6) + 9 * (r.ca !== undefined ? 1 + 2 * r.ca : r.cl !== undefined ? 2 + 2 * r.cl : 0) : 1 + (r.wz - 6) + 8 * (r.ca === undefined ? 0 : r.ca + 1));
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
  const parts = Object.fromEntries(streams.map((k) => [k, S[k].done()]));
  const linksDone = L.done();
  const tile = (keys, sets) => {
    const w = new Writer();
    if (v3) w.u8((keys ? KEYSETS : 0) | (evenPoints ? EVEN_POINTS : 0) | (water ? WATER : 0) | (links ? LINKS : 0));
    writeDictionary(w, dict, keys);
    w.uv(records.length);
    // (Without key sets the values stream has only version 8's numbers.)
    const ps = streams.map((k) => (k === "sets" ? sets : k === "vals" && !keys ? nums.done() : parts[k]));
    if (links) ps.push(linksDone);
    for (const p of ps) w.uv(p.length);
    for (const p of ps) w.bytes(p);
    return w.done();
  };
  if (both) return { plain: tile(false, parts.sets), keysets: tile(true, keySets.done()) };
  return tile(keys, parts.sets);
}

// version: 1 to 8 (above); options (version 3 on): { keysets }.
export function encodeTile(records, version = 1, options) {
  if (version >= 2) return encodeColumns(records, version, options);
  const dict = dictionary(records);
  const { sid, setId, setKey } = dict;
  const w = new Writer();
  writeDictionary(w, dict);
  w.uv(records.length);
  const lastId = [0, 0, 0];
  let px = 0, py = 0;
  const line = (pts) => { w.uv(pts.length); let x = px, y = py; for (const [lon, lat] of pts) { const X = q(lon), Y = q(lat); w.sv(X - x); w.sv(Y - y); x = X; y = Y; } };
  const geom = (g) => {
    w.u8(GEOMS.indexOf(g.type));
    switch (g.type) {
      case "Point": w.sv(q(g.coordinates[0]) - px); w.sv(q(g.coordinates[1]) - py); break;
      case "LineString": case "MultiPoint": line(g.coordinates); break;
      case "Polygon": case "MultiLineString": w.uv(g.coordinates.length); g.coordinates.forEach(line); break;
      case "MultiPolygon": w.uv(g.coordinates.length); for (const p of g.coordinates) { w.uv(p.length); p.forEach(line); } break;
      case "GeometryCollection": w.uv(g.geometries.length); g.geometries.forEach(geom); break;
      default: throw new Error(`goblin: geometry ${g.type}`);
    }
  };
  for (const r of records) {
    const t = TYPES.indexOf(r.t);
    // flags: type (2 bits), b, tl (2 bits: none, true, blob), g, o, m
    const tl = r.tl === "blob" ? 2 : r.tl ? 1 : 0;
    w.u8(t | (r.b ? 4 : 0) | (tl << 3) | (r.g ? 32 : 0) | (r.o ? 64 : 0) | (r.m ? 128 : 0));
    w.sv(r.id - lastId[t]); lastId[t] = r.id;
    w.uv(setId.get(setKey(r.tags)));
    const X = q(r.p[0]), Y = q(r.p[1]);
    w.sv(X - px); w.sv(Y - py); px = X; py = Y;
    if (r.b) { w.sv(X - q(r.b[0])); w.sv(Y - q(r.b[1])); w.sv(q(r.b[2]) - X); w.sv(q(r.b[3]) - Y); } // (a relation's label point may be outside its box)
    if (r.g) geom(r.g);
    if (r.o) geom(r.o);
    if (r.m) {
      w.uv(r.m.length);
      let last = 0;
      for (const [mt, mid, role] of r.m) { w.uv(TYPES.indexOf(mt) + 3 * sid.get(role || "")); w.sv(mid - last); last = mid; }
    }
  }
  return w.done();
}

// ---------- reading ----------

function decodeColumns(bytes, version, keep) {
  const v3 = version >= 3, v4 = version >= 4, v5 = version >= 5, v8 = version >= 8, v9 = version >= 9, v11 = version >= 11, streams = v3 ? STREAMS3 : STREAMS;
  const pt = v11 ? fromCell : (x, y) => [x / Q, y / Q]; // a point from whole units
  const box = (w, s, e, n) => (v11 ? [...fromCell(w, s), ...fromCell(e, n)] : [w / Q, s / Q, e / Q, n / Q]);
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
  const head = v3 ? h.u8() : 0, keys = head & KEYSETS, evenPoints = head & EVEN_POINTS, water = head & WATER, links = head & LINKS;
  const dec = new TextDecoder();
  const strings = new Array(h.uv());
  for (let i = 0; i < strings.length; i++) { const k = h.uv(); strings[i] = dec.decode(bytes.subarray(h.p, h.p + k)); h.p += k; }
  const sets = new Array(h.uv()); // tag sets, or (KEYSETS) key sets
  const numKeys = new Array(sets.length).fill(null); // (version 8, tag sets) the keys whose values are numbers
  for (let i = 0; i < sets.length; i++) {
    const k = h.uv();
    if (keys) { const ks = new Array(k); for (let j = 0; j < k; j++) ks[j] = strings[h.uv()]; sets[i] = ks; }
    else if (!v8) { const t = {}; for (let j = 0; j < k; j++) { const key = strings[h.uv()]; t[key] = strings[h.uv()]; } sets[i] = t; }
    else {
      const t = {};
      for (let j = 0; j < k; j++) {
        const key = strings[h.uv()], v = h.uv();
        t[key] = v ? strings[v - 1] : "";
        if (!v) (numKeys[i] ||= []).push(key);
      }
      sets[i] = t;
    }
  }
  const count = h.uv();
  const lengths = streams.map(() => h.uv());
  if (links) h.uv(); // (the links stream's length: it comes last)
  const S = {};
  let start = h.p;
  streams.forEach((k, i) => { S[k] = reader(start); start += lengths[i]; });
  const L = links ? reader(start) : null;
  let lastPa = 0, lastNode = 0;
  const vals = S.vals;
  const { flags, ids, pts, boxes, shape, coords, members } = S;
  const out = keep ? [] : new Array(count);
  const SKIPPED = {}; // (a record not kept: what's read for it, thrown away)
  const scratch = keep ? new Array(sets.length) : null;
  const lastId = [0, 0, 0];
  let px = 0, py = 0, cx = 0, cy = 0;
  let w, s, e, n, first; // while reading a record's shape: its box, and whether it has a coordinate yet
  // skipping: a record not kept, its shape read past (its coordinates still summed, as
  // the next ones are from them), nothing made.
  let skipping = false;
  const coord = (step = 1) => {
    cx += step * coords.sv(); cy += step * coords.sv();
    if (skipping) { if (first) { first = false; px = cx; py = cy; } return null; }
    if (cx < w) w = cx; if (cx > e) e = cx; if (cy < s) s = cy; if (cy > n) n = cy;
    if (first) { first = false; px = cx; py = cy; }
    return pt(cx, cy);
  };
  const corners = (c) => { for (const p of c) { const [x, y] = v11 ? toCell(p) : [q(p[0]), q(p[1])]; if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; } return c; };
  const line = () => {
    const u = shape.uv(), closed = v3 && u & 1, coarse = v4 && u & 2, k = v5 ? Math.floor(u / 8) : v4 ? Math.floor(u / 4) : v3 ? (u - closed) / 2 : u;
    if (v11 && u & 4) {
      const angle = shape.uv(), mostly = coarse;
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
    if (v5 && u & 4) {
      const angle = shape.uv();
      coord();
      const rx = v9 ? coords.sv() : 0, ry = v9 ? coords.sv() : 0;
      if (skipping) { for (let i = 0; i < k - 2; i++) coords.sv(); return null; }
      const d = new Array(k - 2);
      for (let i = 0; i < k - 2; i++) d[i] = coords.sv();
      return corners(v9 ? squareRing(cx * 10 + rx, cy * 10 + ry, angle, d, FINE) : squareRing(cx, cy, angle, d));
    }
    if (skipping) { for (let i = 0; i < k; i++) if (coarse && i) coord(2); else coord(); return null; }
    const c = new Array(closed ? k + 1 : k);
    for (let i = 0; i < k; i++) c[i] = coarse && i ? coord(2) : coord();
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
    const si = S.sets.uv();
    let tags = sets[si];
    // (Filtering: a record's own tags filled in one object per set, used again, and
    // copied only for a record kept.)
    const own = keys || numKeys[si];
    const into = !own ? null : keep ? (scratch[si] ||= keys ? {} : { ...tags }) : keys ? {} : { ...tags };
    if (keys) {
      if (v8) for (const k of tags) { const v = vals.uv(); into[k] = v % 2 ? String((v - 1) / 2) : strings[v / 2]; }
      else for (const k of tags) into[k] = strings[vals.uv()];
    } else if (own) for (const k of numKeys[si]) into[k] = String(vals.uv());
    if (own) tags = into;
    skipping = !!keep && !keep(tags, TYPES[t], id);
    if (keep && own && !skipping) tags = { ...tags };
    const r = skipping ? SKIPPED : { t: TYPES[t], id, tags };
    if (f & 32) {
      w = s = Infinity; e = n = -Infinity; first = true;
      r.g = geom();
      first = false;
      if (w <= e) r.b = box(w, s, e, n);
    } else {
      if (evenPoints) { px = down(px) + 2 * pts.sv(); py = down(py) + 2 * pts.sv(); } else { px += pts.sv(); py += pts.sv(); }
      cx = px; cy = py;
      if (!skipping) r.p = pt(px, py);
      if (f & 4) { const bw = boxes.sv(), bs = boxes.sv(), be = boxes.sv(), bn = boxes.sv(); if (!skipping) r.b = box(px - bw, py - bs, px + be, py + bn); }
    }
    const tl = (f >> 3) & 3;
    if (tl === 3) r.pt = boxes.uv();
    else if (tl) r.tl = tl === 2 ? "blob" : true;
    if (water && tl === 1) {
      const v = boxes.uv();
      if (v && v8) {
        r.wz = 6 + ((v - 1) % 9);
        const sz = Math.floor((v - 1) / 9);
        if (sz) { if (sz % 2) r.ca = (sz - 1) / 2; else r.cl = (sz - 2) / 2; }
      } else if (v) { r.wz = 6 + ((v - 1) % 8); if (v > 8) r.ca = Math.floor((v - 1) / 8) - 1; }
    }
    if (f & 64) r.o = geom();
    if (f & 128) {
      const k = members.uv();
      if (skipping) for (let j = 0; j < k; j++) { members.uv(); members.sv(); }
      else {
        const m = new Array(k);
        let last = 0;
        for (let j = 0; j < k; j++) { const tr = members.uv(); last += members.sv(); m[j] = [TYPES[tr % 3], last, strings[Math.floor(tr / 3)]]; }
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
  return out;
}

/** A tile's (or chunk's) records. keep(tags, type, id): if given, only the records it
 *  keeps, the others' shapes read past without being made (most of a query's, #344). */
export function decodeTile(bytes, version = 1, keep = null) {
  if (version >= 2) return decodeColumns(bytes, version, keep);
  if (keep) return decodeTile(bytes, version).filter((r) => keep(r.tags, r.t, r.id));
  let p = 0;
  const uv = () => { let v = 0, s = 1, c; do { c = bytes[p++]; v += (c & 127) * s; s *= 128; } while (c & 128); return v; };
  const sv = () => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const dec = new TextDecoder();
  const strings = new Array(uv());
  for (let i = 0; i < strings.length; i++) { const n = uv(); strings[i] = dec.decode(bytes.subarray(p, p + n)); p += n; }
  const sets = new Array(uv());
  for (let i = 0; i < sets.length; i++) { const n = uv(), t = {}; for (let k = 0; k < n; k++) { const key = strings[uv()]; t[key] = strings[uv()]; } sets[i] = t; }
  const count = uv();
  const out = new Array(count);
  const lastId = [0, 0, 0];
  let px = 0, py = 0;
  const line = () => { const n = uv(), pts = new Array(n); let x = px, y = py; for (let i = 0; i < n; i++) { x += sv(); y += sv(); pts[i] = [x / Q, y / Q]; } return pts; };
  const geom = () => {
    const type = GEOMS[bytes[p++]];
    switch (type) {
      case "Point": return { type, coordinates: [(px + sv()) / Q, (py + sv()) / Q] };
      case "LineString": case "MultiPoint": return { type, coordinates: line() };
      case "Polygon": case "MultiLineString": { const n = uv(), c = new Array(n); for (let i = 0; i < n; i++) c[i] = line(); return { type, coordinates: c }; }
      case "MultiPolygon": { const n = uv(), c = new Array(n); for (let i = 0; i < n; i++) { const k = uv(), rings = new Array(k); for (let j = 0; j < k; j++) rings[j] = line(); c[i] = rings; } return { type, coordinates: c }; }
      case "GeometryCollection": { const n = uv(), g = new Array(n); for (let i = 0; i < n; i++) g[i] = geom(); return { type, geometries: g }; }
    }
    throw new Error(`goblin: geometry type ${type}`);
  };
  for (let i = 0; i < count; i++) {
    const f = bytes[p++], t = f & 3;
    const id = (lastId[t] += sv());
    const r = { t: TYPES[t], id, tags: sets[uv()] };
    px += sv(); py += sv();
    r.p = [px / Q, py / Q];
    if (f & 4) { const w = sv(), s = sv(), e = sv(), n = sv(); r.b = [(px - w) / Q, (py - s) / Q, (px + e) / Q, (py + n) / Q]; }
    const tl = (f >> 3) & 3;
    if (tl) r.tl = tl === 2 ? "blob" : true;
    if (f & 32) r.g = geom();
    if (f & 64) r.o = geom();
    if (f & 128) {
      const n = uv(), m = new Array(n);
      let last = 0;
      for (let k = 0; k < n; k++) { const tr = uv(); last += sv(); m[k] = [TYPES[tr % 3], last, strings[Math.floor(tr / 3)]]; }
      r.m = m;
    }
    out[i] = r;
  }
  return out;
}
