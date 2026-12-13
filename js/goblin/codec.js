// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar's binary tile format ("goblin-1"), gzipped on top. A tile is a
// list of records, as tools/goblin/build.mjs makes them and js/goblin/index.js reads them:
//   { t: "n"|"w"|"r", id, tags, p: [lon, lat], b?: [w, s, e, n], tl?: true|"blob",
//     g?: geometry, o?: coarse geometry, m?: [[t, id, role], …] }
// Encoded:
//   strings   every key, value and role, most used first (small numbers for common ones)
//   tag sets  each distinct set once (thousands of buildings are just building=yes)
//   records   in order: flags, id (delta from the last of its type), its tag set,
//             p (delta from the last p), b (from p), geometry, members
// Coordinates are whole numbers of 1e-5° (~1 m), the builder's own rounding; within a
// line, each point is a delta from the last.

const TYPES = ["n", "w", "r"];
const GEOMS = ["Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon", "GeometryCollection"];
const Q = 1e5;
const q = (v) => Math.round(v * Q);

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

export function encodeTile(records) {
  // Strings, most used first.
  const uses = new Map();
  const use = (s) => uses.set(s, (uses.get(s) || 0) + 1);
  for (const r of records) {
    for (const k in r.tags) { use(k); use(String(r.tags[k])); }
    for (const m of r.m || []) use(m[2] || "");
  }
  const strings = [...uses.keys()].sort((a, b) => uses.get(b) - uses.get(a));
  const sid = new Map(strings.map((s, i) => [s, i]));
  // Tag sets, most used first.
  const setUses = new Map();
  const setKey = (t) => Object.entries(t).map(([k, v]) => `${sid.get(k)},${sid.get(String(v))}`).join(";");
  for (const r of records) { const k = setKey(r.tags); setUses.set(k, (setUses.get(k) || 0) + 1); }
  const sets = [...setUses.keys()].sort((a, b) => setUses.get(b) - setUses.get(a));
  const setId = new Map(sets.map((s, i) => [s, i]));

  const w = new Writer();
  const enc = new TextEncoder();
  w.uv(strings.length);
  for (const s of strings) { const b = enc.encode(s); w.uv(b.length); w.bytes(b); }
  w.uv(sets.length);
  for (const s of sets) {
    const pairs = s ? s.split(";") : [];
    w.uv(pairs.length);
    for (const p of pairs) { const [k, v] = p.split(","); w.uv(+k); w.uv(+v); }
  }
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

export function decodeTile(bytes) {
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
