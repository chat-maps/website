// SPDX-License-Identifier: AGPL-3.0-only
// A sidecar tile's records in binary (tileExt "rec.zst", zstd'd): what goblin-rs
// and goblin-rs write, for themed and kinds to read, instead of JSON, a fifth of whose time
// went to reading it (BC). Decoded, the same records as JSON.parse gave (their fields' order
// aside). goblin-rs's recbin.rs is the same, byte for byte (CI compares the two builds).
//
// "GR1\n", then the records: a count, then each
//   t (0 n, 1 w, 2 r), id, flags (which of b, p, pt, wz, ca, cl, g, o, m, sq, pa, j it has), tl
//   (0 none, 1 true, 2 "blob"), its tags (a count, then key, value: in a JS object's order),
//   then those it has, in that order.
// Numbers are varints (zigzag where signed); strings, a varint of their UTF-8 bytes, then
// them. Coordinates (p, b, a shape's) are in whole cells of the tile grid (lon, lat pairs:
// js/goblin/codec.js toCell), or whole 1e-5 or 1e-7 degrees, where that gives them back
// exactly (a shape's as deltas, one after another), else as doubles: a scale byte says which
// (0: 1e5, 1: 1e7, 2: doubles, 3: cells). A shape: its type, then for a collection
// its shapes, else its scale and its points, each list a count first.
// m: a count, then each member's type, id + 1 (0: none), role. sq: a count, then each
// ring's 0, 1, or 2 then its numbers (a count, then zigzag); 3, those then its nodes' cells (#1283:
// a count, then x, y each from the one before; read past here). pa (#646: its parent
// relations' IDs, sorted): a count, then each one's from the one before. j (#646: a network
// way's junctions, [index of its point, node ID] each): a count, then each one's index from
// the one before, and its ID from the one before (zigzag).
// "GR2\n" (#689): g's squared rings (sq's numbers) as their first corner alone, where the
// numbers give its points back exactly (as the tiles' codec makes them): a list's count 0,
// then 1 (a square ring) or 2 (a mostly-square one; 0: an empty list), its first corner in
// eighths of a cell (from 8 × the last point's cell, in scale 3; else as they are), and a
// mostly-square one's corners. ("GR1\n" still read.)

import { toCell, fromCell, toEighth, fromEighth, squareCorners, mostlyRing, STEP11 } from "../../js/goblin/codec.js";

const MAGIC = [0x47, 0x52, 0x32, 0x0a], MAGIC_1 = [0x47, 0x52, 0x31, 0x0a]; // "GR2\n", "GR1\n"
const TYPES = ["n", "w", "r"];
const GEOMS = ["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon", "GeometryCollection"];
const FIELDS = ["b", "p", "pt", "wz", "ca", "cl", "g", "o", "m", "sq", "pa", "j"];
const SCALES = [1e5, 1e7];

class Writer {
  constructor() { this.buf = new Uint8Array(1 << 16); this.n = 0; }
  room(k) {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const b = new Uint8Array(size); b.set(this.buf.subarray(0, this.n)); this.buf = b;
  }
  byte(v) { this.room(1); this.buf[this.n++] = v; }
  uv(v) { this.room(8); while (v >= 128) { this.buf[this.n++] = (v % 128) + 128; v = Math.floor(v / 128); } this.buf[this.n++] = v; }
  sv(v) { this.uv(v >= 0 ? v * 2 : -v * 2 - 1); }
  str(s) { const b = Buffer.from(s, "utf8"); this.uv(b.length); this.room(b.length); this.buf.set(b, this.n); this.n += b.length; }
  f64(v) { this.room(8); new DataView(this.buf.buffer).setFloat64(this.n, v + 0, true); this.n += 8; }
}

// Which scale gives back every value exactly: 0 (1e5), 1 (1e7), 3 (lon, lat pairs on the
// tile grid, as whole cells: js/goblin/codec.js toCell), or 2 (none: doubles).
const onGrid = (values) => {
  if (!values.length || values.length % 2) return false;
  for (let k = 0; k < values.length; k += 2) { const [x, y] = toCell([values[k], values[k + 1]]), [a, b] = fromCell(x, y); if (a !== values[k] || b !== values[k + 1]) return false; }
  return true;
};
const scaleOf = (values) => {
  if (onGrid(values)) return 3;
  for (let s = 0; s < SCALES.length; s++) if (values.every((v) => Math.abs(v) < 1e8 && Math.round(v * SCALES[s]) / SCALES[s] === v)) return s;
  return 2;
};
const lists = (g) => (g.type === "Point" ? [[g.coordinates]] : g.type === "MultiPoint" || g.type === "LineString" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates.flat() : g.coordinates);

// A squared ring's points (#689), closed, from its first corner, its sq numbers ([angle,
// walls…], or [-(angle + 1), head…, numbers…]) and a mostly-square one's corners.
export function squarePoints(first, v, k) {
  if (v[0] >= 0) return squareCorners(first, v[0], v.slice(1), STEP11);
  const nh = 1 + Math.floor(v[1] / 2);
  return mostlyRing(first, -v[0] - 1, k, v.slice(1, nh + 1), v.slice(nh + 1));
}
const same = (a, b) => a.length === b.length && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);

function writeGeom(w, g, sq = null) {
  const ty = GEOMS.indexOf(g.type);
  w.byte(ty);
  if (g.type === "GeometryCollection") { w.uv(g.geometries.length); for (const x of g.geometries) writeGeom(w, x); return; }
  const ls = lists(g);
  const squares = ls.map((l, i) => {
    const v = sq?.[i];
    if (!Array.isArray(v) || ty < 2 || l.length < 2) return null;
    const [ex, ey] = toEighth(l[0]), k = l.length - 1;
    let got;
    try { got = squarePoints(fromEighth(ex, ey), v, k); } catch { return null; }
    return same(got, l) ? [ex, ey, k, v[0] < 0] : null;
  });
  const values = [];
  ls.forEach((l, i) => { if (!squares[i]) for (const [x, y] of l) values.push(x, y); });
  const s = scaleOf(values);
  w.byte(s);
  let px = 0, py = 0, li = 0;
  const pts = (l) => {
    const square = squares[li++];
    if (square) {
      const [ex, ey, k, mostly] = square, [bx, by] = s === 3 ? [8 * px, 8 * py] : [0, 0];
      w.uv(0); w.byte(mostly ? 2 : 1); w.sv(ex - bx); w.sv(ey - by);
      if (mostly) w.uv(k);
      return;
    }
    w.uv(l.length);
    if (!l.length && ty >= 2) w.byte(0);
    for (const [x, y] of l) {
      if (s === 2) { w.f64(x); w.f64(y); continue; }
      const [X, Y] = s === 3 ? toCell([x, y]) : [Math.round(x * SCALES[s]), Math.round(y * SCALES[s])];
      w.sv(X - px); w.sv(Y - py); px = X; py = Y;
    }
  };
  switch (g.type) {
    case "Point": pts([g.coordinates]); break;
    case "MultiPoint": case "LineString": pts(g.coordinates); break;
    case "MultiLineString": case "Polygon": w.uv(g.coordinates.length); g.coordinates.forEach(pts); break;
    case "MultiPolygon": w.uv(g.coordinates.length); for (const p of g.coordinates) { w.uv(p.length); p.forEach(pts); } break;
  }
}
function writeNums(w, values) {
  const s = scaleOf(values);
  w.byte(s);
  if (s === 3) { for (let k = 0; k < values.length; k += 2) { const [x, y] = toCell([values[k], values[k + 1]]); w.sv(x); w.sv(y); } return; }
  for (const v of values) if (s === 2) w.f64(v); else w.sv(Math.round(v * SCALES[s]));
}

/** Records (build.mjs's) -> bytes. */
export function encodeRecords(records) {
  const w = new Writer();
  for (const b of MAGIC) w.byte(b);
  w.uv(records.length);
  for (const r of records) {
    w.byte(TYPES.indexOf(r.t));
    w.uv(r.id);
    let flags = 0;
    FIELDS.forEach((k, i) => { if (r[k] !== undefined) flags += 2 ** i; });
    w.uv(flags);
    w.byte(r.tl === true ? 1 : r.tl === "blob" ? 2 : 0);
    const tags = Object.entries(r.tags);
    w.uv(tags.length);
    for (const [k, v] of tags) { w.str(k); w.str(v); }
    if (r.b !== undefined) writeNums(w, r.b);
    if (r.p !== undefined) writeNums(w, r.p);
    for (const k of ["pt", "wz", "ca", "cl"]) if (r[k] !== undefined) w.uv(r[k]);
    if (r.g !== undefined) writeGeom(w, r.g, r.sq);
    if (r.o !== undefined) writeGeom(w, r.o);
    if (r.m !== undefined) {
      w.uv(r.m.length);
      for (const [t, id, role] of r.m) { w.byte(TYPES.indexOf(t)); w.uv(id === null ? 0 : id + 1); w.str(role); }
    }
    if (r.sq !== undefined) {
      w.uv(r.sq.length);
      for (const x of r.sq) {
        if (Array.isArray(x)) { w.byte(2); w.uv(x.length); for (const v of x) w.sv(v); } else w.byte(x);
      }
    }
    if (r.pa !== undefined) { w.uv(r.pa.length); let last = 0; for (const id of r.pa) { w.uv(id - last); last = id; } }
    if (r.j !== undefined) { w.uv(r.j.length); let li = 0, lid = 0; for (const [k, id] of r.j) { w.uv(k - li); w.sv(id - lid); li = k; lid = id; } }
  }
  return w.buf.subarray(0, w.n);
}

/** Bytes (encodeRecords's) -> the records. */
export function decodeRecords(bytes) {
  const b = bytes, dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = new TextDecoder();
  let i = 0;
  const v2 = MAGIC.every((m, j) => b[j] === m);
  if (!v2 && MAGIC_1.some((m, j) => b[j] !== m)) throw new Error("recbin: not a records file");
  let squares = [];
  i = MAGIC.length;
  const uv = () => { let v = 0, mul = 1, c; do { c = b[i++]; v += (c & 127) * mul; mul *= 128; } while (c >= 128); return v; };
  const sv = () => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const str = () => { const n = uv(); const s = text.decode(b.subarray(i, i + n)); i += n; return s; };
  const f64 = () => { const v = dv.getFloat64(i, true); i += 8; return v; };
  const nums = (n) => {
    const s = b[i++], out = [];
    if (s === 3) { for (let k = 0; k < n; k += 2) { const x = sv(), y = sv(); out.push(...fromCell(x, y)); } return out; }
    for (let k = 0; k < n; k++) out.push(s === 2 ? f64() : sv() / SCALES[s]);
    return out;
  };
  const geom = () => {
    const type = GEOMS[b[i++]];
    if (type === "GeometryCollection") { const n = uv(), geometries = []; for (let k = 0; k < n; k++) geometries.push(geom()); return { type, geometries }; }
    const s = b[i++], lines = GEOMS.indexOf(type) >= 2;
    let px = 0, py = 0, li = 0;
    const pts = () => {
      const n = uv(), out = [];
      li++;
      if (!n && v2 && lines) {
        const kind = b[i++];
        if (kind) { const [bx, by] = s === 3 ? [8 * px, 8 * py] : [0, 0]; const ex = bx + sv(), ey = by + sv(); squares.push([out, li - 1, ex, ey, kind === 2 ? uv() : 0]); }
        return out;
      }
      for (let k = 0; k < n; k++) {
        if (s === 2) { out.push([f64(), f64()]); continue; }
        px += sv(); py += sv(); out.push(s === 3 ? fromCell(px, py) : [px / SCALES[s], py / SCALES[s]]);
      }
      return out;
    };
    const many = (f) => { const n = uv(), out = []; for (let k = 0; k < n; k++) out.push(f()); return out; };
    switch (type) {
      case "Point": return { type, coordinates: pts()[0] };
      case "MultiPoint": case "LineString": return { type, coordinates: pts() };
      case "MultiLineString": case "Polygon": return { type, coordinates: many(pts) };
      case "MultiPolygon": return { type, coordinates: many(() => many(pts)) };
    }
    throw new Error(`recbin: shape type ${type}`);
  };
  const records = new Array(uv());
  for (let n = 0; n < records.length; n++) {
    const t = TYPES[b[i++]], id = uv(), flags = uv(), tl = b[i++];
    const has = (k) => Math.floor(flags / 2 ** FIELDS.indexOf(k)) % 2 === 1;
    const kv = [];
    for (let k = uv(); k > 0; k--) kv.push([str(), str()]);
    // (Object.fromEntries: a key such as "__proto__" an own key, as JSON.parse makes it.)
    const r = { t, id, tags: Object.fromEntries(kv) };
    if (has("b")) r.b = nums(4);
    if (has("p")) r.p = nums(2);
    if (tl) r.tl = tl === 1 ? true : "blob";
    for (const k of ["pt", "wz", "ca", "cl"]) if (has(k)) r[k] = uv();
    squares = [];
    if (has("g")) r.g = geom();
    const sqs = squares;
    if (has("o")) { squares = []; r.o = geom(); if (squares.length) throw new Error("recbin: a squared ring in o"); }
    if (has("m")) { const m = []; for (let k = uv(); k > 0; k--) { const mt = TYPES[b[i++]], mid = uv(); m.push([mt, mid ? mid - 1 : null, str()]); } r.m = m; }
    if (has("sq")) { const sq = []; for (let k = uv(); k > 0; k--) { const x = b[i++]; if (x >= 2) { const v = []; for (let j = uv(); j > 0; j--) v.push(sv()); if (x === 3) for (let j = 2 * uv(); j > 0; j--) sv(); sq.push(v); } else sq.push(x); } r.sq = sq; }
    // (g's squared rings, by sq's numbers: #689.)
    for (const [out, li, ex, ey, k] of sqs) {
      const v = r.sq?.[li];
      if (!Array.isArray(v)) throw new Error(`recbin: ring ${li} squared, its sq not`);
      out.push(...squarePoints(fromEighth(ex, ey), v, k));
    }
    if (has("pa")) { const pa = []; let last = 0; for (let k = uv(); k > 0; k--) pa.push((last += uv())); r.pa = pa; }
    if (has("j")) { const j = []; let li = 0, lid = 0; for (let k = uv(); k > 0; k--) { li += uv(); lid += sv(); j.push([li, lid]); } r.j = j; }
    records[n] = r;
  }
  if (i !== b.length) throw new Error("recbin: more after the records");
  return records;
}
