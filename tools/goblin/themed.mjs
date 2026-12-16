// A goblin sidecar (tools/goblin/build.mjs's JSON tiles) as "goblin-10": one file of
// tiles read by byte range, each tile a head (js/goblin/themes.js), its way names
// (wayNamesOf), its records theme by theme (poi in pieces, poiPieces: t.pieces their sizes),
// then its huge shapes one by one, each part gzipped on its own (js/goblin/codec.js,
// version 8; goblin-9 was the same with poi whole, goblin-8 to -2 with versions 7 to 1).
// Its square rings (a building's, r.sq) are kept as such; the rest are written as they are.
// Coordinates go on a ~2 m grid first (tools/goblin/grid.mjs; GRID=1: left at ~1 m).
// Tiles are converted by JOBS worker threads (default: one per core), written in order.
//   [JOBS=n] node tools/goblin/themed.mjs SIDECAR_DIR OUTDIR
// (tools/goblin-rs does the same, byte for byte, in about half the time and a quarter
// of the memory: goblin-rs themed SIDECAR_DIR OUTDIR. CI checks that both agree.)
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { readFile, writeFile, mkdir, open, rename } from "node:fs/promises";
import { gunzipSync, gzipSync, zstdDecompressSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { encodeTile, decodeTile, stored } from "../../js/goblin/codec.js";
import { THEMES, themeOf, headOf, wayNamesOf, poiPieces, PIECE } from "../../js/goblin/themes.js";
import { queryKeys } from "./keys.mjs";
import { onGrid } from "./grid.mjs";

const W = isMainThread ? null : workerData;
const [src, out] = W ? W.args : process.argv.slice(2);
const index = JSON.parse(await readFile(`${src}/index.json`, "utf8"));
const gz = (b) => gzipSync(b, { level: 9 });
// The keys a query can test: only theirs keep values in a head. (KEYS=all: every key.)
const keys = process.env.KEYS === "all" ? null : queryKeys();
// A shape bigger than this (as JSON) is read apart: about 1,500 points.
const BIG = 20000;
// Without writing the JSON: a coordinate takes 6 ("[0,0],") to 23 ("[-180.12345,-85.12345],")
// characters, and a shape's brackets and names a few more per line, so only shapes in between
// need it written to tell.
const points = (g) => {
  switch (g.type) {
    case "Point": return [1, 1];
    case "LineString": case "MultiPoint": return [g.coordinates.length, 1];
    case "Polygon": case "MultiLineString": return [g.coordinates.reduce((n, l) => n + l.length, 0), g.coordinates.length];
    case "MultiPolygon": { let n = 0, l = 0; for (const p of g.coordinates) for (const r of p) { n += r.length; l++; } return [n, l]; }
    case "GeometryCollection": { let n = 0, l = 0; for (const x of g.geometries) { const [a, b] = points(x); n += a; l += b + 1; } return [n, l]; }
  }
  return [Infinity, 0];
};
const isBig = (g) => {
  const [n, lines] = points(g);
  if (n * 23 + lines * 4 + 80 <= BIG) return false;
  if (n * 6 > BIG) return true;
  return JSON.stringify(g).length > BIG;
};
// The round trip's check: the decoded records equal the stored ones, as JSON data (key
// order aside; -0 is 0). Should that fail, isDeepStrictEqual has the last word.
function same(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  let n = 0;
  for (const k in a) { if (!Object.hasOwn(b, k) || !same(a[k], b[k])) return false; n++; }
  for (const k in b) n--;
  return n === 0;
}
const sameRecords = (back, want) => same(back, want) || isDeepStrictEqual(back, want);
// One tile: its parts, in the order they're written, and their sizes.
async function convert(t) {
  const grid = { coarse: 0, fine: 0, square: 0 };
  const ext = index.tileExt || "json.gz";
  const file = await readFile(`${src}/tiles/${t.tip}.${ext}`);
  const raw = JSON.parse((ext.endsWith(".zst") ? zstdDecompressSync(file) : gunzipSync(file)).toString());
  const all = process.env.GRID === "1" ? raw : onGrid(raw, grid);
  // Huge shapes (a country, a long route) apart, after the themes: read only for a
  // feature that matched. The head says where each is, and the feature's tags and
  // box, so a query knows from the head alone which it will want: [type, id, "g"|"o",
  // offset from the end of the themes, bytes, tags, bbox].
  const bigs = [], big = [];
  let at = 0;
  const records = all.map((r) => {
    let out = r;
    for (const kind of ["g", "o"]) {
      if (!r[kind] || !isBig(r[kind])) continue;
      const b = gz(encodeTile([{ t: r.t, id: r.id, tags: {}, p: r.p, g: r[kind], sq: kind === "g" ? r.sq : undefined }], 8));
      bigs.push(b);
      big.push([r.t, r.id, kind, at, b.length, r.tags, r.b]);
      at += b.length;
      out = { ...out };
      delete out[kind];
      if (kind === "g") delete out.sq;
    }
    return out;
  });
  const parts = THEMES.map(() => []);
  for (const r of records) parts[themeOf(r)].push(r);
  // The poi in pieces (js/goblin/themes.js poiPieces): its records in their order, and
  // each one's theme bits, its piece's with poi's.
  const pieces = parts[0].length ? poiPieces(parts[0]) : [];
  parts[0] = pieces.flat();
  const bits = new Map();
  pieces.forEach((rs, j) => { for (const r of rs) bits.set(r, 1 | (1 << (PIECE + j))); });
  const head = gz(JSON.stringify({ ...headOf(records, { keys, bits: records.map((r) => bits.get(r) ?? 1 << themeOf(r)) }), big }));
  // Each theme's records (each poi piece's) with whole tag sets, or with key sets and values: the smaller.
  const encode = (rs, what) => {
    if (!rs.length) return Buffer.alloc(0);
    const both = encodeTile(rs, 8, { both: true }), a = gz(both.plain), b = gz(both.keysets);
    const c = b.length < a.length ? b : a;
    if (!sameRecords(decodeTile(gunzipSync(c), 8), rs.map(stored))) throw new Error(`tile ${t.tip} ${what}: round trip differs`);
    return c;
  };
  const pieceBytes = pieces.map((rs, j) => encode(rs, `poi piece ${j}`));
  const chunks = parts.map((rs, i) => (i === 0 ? Buffer.concat(pieceBytes) : encode(rs, `theme ${THEMES[i]}`)));
  const names = gz(wayNamesOf(parts));
  const bytes = Buffer.concat([head, names, ...chunks, ...bigs]);
  return { bytes, grid, sizes: { head: head.length, wayNames: names.length, chunks: chunks.map((c) => c.length), ...(pieces.length ? { pieces: pieceBytes.map((c) => c.length) } : {}), big: at } };
}

if (W) {
  // A worker thread: the next tile not yet taken, till there are none.
  const next = new Int32Array(W.next);
  for (let k; (k = Atomics.add(next, 0, 1)) < index.tiles.length;) {
    const r = await convert(index.tiles[k]);
    const bytes = new Uint8Array(r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.length));
    parentPort.postMessage({ k, ...r, bytes }, [bytes.buffer]);
  }
  process.exit(0);
}
await mkdir(out, { recursive: true });
// The pack, in parts of at most PART_MAX bytes (the upload proxy takes at most ~100 MB
// at a time; no tile spans two), or one tiles.pack when it all fits in one.
const PART_MAX = +(process.env.PART_MAX || 90e6);
const parts = [{ file: "tiles.0.pack", start: 0 }];
let fh = await open(`${out}/tiles.0.pack`, "w");
const grid = { coarse: 0, fine: 0, square: 0 };
let offset = 0, heads = 0, bigBytes = 0, wayNameBytes = 0;
const perTheme = THEMES.map(() => 0);
// Tiles written in the index's order, however the threads finish: the ones ahead wait.
const ready = new Map();
let written = 0, writing = Promise.resolve();
const write = async () => {
  while (ready.has(written)) {
    const { bytes, grid: g, sizes } = ready.get(written);
    ready.delete(written);
    const t = index.tiles[written++];
    if (offset > parts.at(-1).start && offset + bytes.length - parts.at(-1).start > PART_MAX) {
      await fh.close();
      parts.push({ file: `tiles.${parts.length}.pack`, start: offset });
      fh = await open(`${out}/${parts.at(-1).file}`, "w");
    }
    await fh.write(bytes);
    Object.assign(t, { offset, ...sizes });
    t.bytes = bytes.length;
    wayNameBytes += sizes.wayNames;
    bigBytes += sizes.big;
    offset += t.bytes;
    heads += sizes.head;
    sizes.chunks.forEach((c, i) => (perTheme[i] += c));
    grid.coarse += g.coarse; grid.fine += g.fine; grid.square += g.square;
  }
};
const JOBS = Math.max(1, +(process.env.JOBS || availableParallelism()));
if (JOBS === 1) for (let k = 0; k < index.tiles.length; k++) { ready.set(k, await convert(index.tiles[k])); await write(); }
else {
  const next = new SharedArrayBuffer(4);
  await Promise.all(Array.from({ length: JOBS }, () => new Promise((resolve, reject) => {
    // (A young generation of ~64 MB a half-space: this makes many short-lived objects,
    // and with the default the collector took a fifth of the time.)
    const w = new Worker(new URL(import.meta.url), { workerData: { args: [src, out], next }, resourceLimits: { maxYoungGenerationSizeMb: 192 } });
    w.on("message", (m) => { ready.set(m.k, m); writing = writing.then(write); });
    w.on("error", reject);
    w.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`worker exited ${code}`))));
  })));
  await writing;
  if (written !== index.tiles.length) throw new Error(`${written} of ${index.tiles.length} tiles written`);
}
await fh.close();
if (parts.length === 1) await rename(`${out}/tiles.0.pack`, `${out}/tiles.pack`);
Object.assign(index, { format: "goblin-10", ...(parts.length === 1 ? { pack: "tiles.pack" } : { parts }), themes: THEMES });
await writeFile(`${out}/index.json`, JSON.stringify(index));
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
if (grid.coarse + grid.fine) console.log(`grid: ${grid.coarse} lines at ~2 m, ${grid.fine} kept at ~1 m, ${grid.square} square`);
console.log(`${index.tiles.length} tiles, ${mb(offset)}: heads ${mb(heads)}, way names ${mb(wayNameBytes)}, huge shapes ${mb(bigBytes)}; ${THEMES.map((n, i) => `${n} ${mb(perTheme[i])}`).join(", ")}`);
