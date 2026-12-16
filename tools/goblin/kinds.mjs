// A by-kind copy of a goblin sidecar's poi, land and routes (#333, step 3), for queries
// over big boxes: the records grouped by kind (kindOf), each kind's in spatial order, in
// blocks read by byte range, so "hospitals in Ontario" reads the hospitals, not every
// tile's poi. Huge shapes aren't copied: a block points at the tile pack's. (The other
// themes a query reads from the tiles, as ever: their heads or columns say which.)
//   node tools/goblin/kinds.mjs SIDECAR_JSON_DIR GOBLIN_DIR
// SIDECAR_JSON_DIR: the JSON tiles GOBLIN_DIR was made from (tools/goblin/themed.mjs),
// read again here the same way, so a block's records are the tiles' own. Writes into
// GOBLIN_DIR kinds.N.pack and kinds.json, and lists them in its index.json ("kinds").
// (A prototype: it holds the records in memory. Ontario takes ~10 GB.)
//
// kinds.json: { version: 2, parts: [{ file, start }], kinds: [[kind, refs]] }.
// A ref: [bbox, at, length, summary, level, big]. Level 0: a block, gzipped records
// (big: their huge shapes, [type, id, "g"|"o", start in the tile pack, bytes]); else a
// piece of a directory, a gzipped JSON list of neighbouring refs a level down. summary:
// of the records under it, as head columns (js/goblin/columns.js), [types, themes,
// { key: entries }], of at most CAP_BLOCK (a block's) or CAP (a directory's) values a
// key: past that, "some value". A kind's refs: its top level, at most ROOT.
import { readFile, writeFile, open } from "node:fs/promises";
import { gunzipSync, gzipSync, zstdDecompressSync } from "node:zlib";
import { encodeTile, decodeTile, stored } from "../../js/goblin/codec.js";
import { headOf } from "../../js/goblin/themes.js";
import { columnsOf } from "../../js/goblin/columns.js";
import { inKinds, kindOf } from "../../js/goblin/kinds.js";
import { queryKeys } from "./keys.mjs";
import { onGrid } from "./grid.mjs";
import { isBig } from "./big.mjs";
import { sameRecords } from "./same.mjs";

const [src, dir] = process.argv.slice(2);
const index = JSON.parse(await readFile(`${dir}/index.json`, "utf8"));
const srcIndex = JSON.parse(await readFile(`${src}/index.json`, "utf8"));
if (!index.parts && !index.pack) throw new Error("kinds: a packed sidecar only");
const keys = process.env.KEYS === "all" ? null : queryKeys();
const BLOCK = (Number(process.env.BLOCK_KB) || 128) * 1024; // (raw JSON, about)
const PART_MAX = +(process.env.PART_MAX || 90e6);
const CELL_BITS = Number(process.env.CELL_BITS ?? 8);
const DIR = (Number(process.env.DIR_KB) || 16) * 1024; // (a directory piece's JSON, about)
const gz = (b) => gzipSync(b, { level: 9 });
const packs = (index.parts || [{ file: index.pack, start: 0 }]).map((p) => ({ ...p }));
for (const p of packs) p.fd = await open(`${dir}/${p.file}`);
const readAt = async (start, length) => {
  let part = packs[0];
  for (const p of packs) if (p.start <= start) part = p;
  const buf = Buffer.alloc(length);
  await part.fd.read(buf, 0, length, start - part.start);
  return buf;
};
// Morton code of a point, 16 bits a side: a kind's records in this order.
const morton = (x, y) => {
  const X = Math.floor(((x + 180) / 360) * 65535), Y = Math.floor(((y + 90) / 180) * 65535);
  let m = 0;
  for (let i = 15; i >= 0; i--) m = m * 4 + ((X >> i) & 1) * 2 + ((Y >> i) & 1);
  return m;
};

const byKind = new Map(); // kind -> [{ r, m, big }]
const srcTiles = new Map(srcIndex.tiles.map((t) => [t.tip, t]));
const ext = srcIndex.tileExt || "json.gz";
for (const [n, t] of index.tiles.entries()) {
  if (!srcTiles.has(t.tip)) throw new Error(`kinds: tile ${t.tip} isn't in ${src}`);
  const file = await readFile(`${src}/tiles/${t.tip}.${ext}`);
  const raw = JSON.parse((ext.endsWith(".zst") ? zstdDecompressSync(file) : gunzipSync(file)).toString());
  const all = process.env.GRID === "1" ? raw : onGrid(raw, { coarse: 0, fine: 0, square: 0 });
  // The tile's huge shapes, where the pack has them: type + id -> [[kind, start, bytes]].
  const head = JSON.parse(gunzipSync(await readAt(t.offset, t.head)).toString());
  const end = t.offset + t.head + (t.wayNames || 0) + t.chunks.reduce((a, c) => a + c, 0);
  const bigs = new Map();
  for (const [type, id, kind, at, length] of head.big || []) {
    if (!bigs.has(type + id)) bigs.set(type + id, []);
    bigs.get(type + id).push([type, id, kind, end + at, length]);
  }
  for (const r0 of all) {
    let r = r0;
    for (const kind of ["g", "o"]) {
      if (!r[kind] || !isBig(r[kind])) continue;
      r = { ...r };
      delete r[kind];
      if (kind === "g") delete r.sq;
    }
    if (!inKinds(r)) continue;
    // (Its box as the tiles keep it: stored's, from its shape, else its point.)
    const box = stored(r).b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]);
    if (!box) continue; // (an empty shape: never found)
    const k = kindOf(r);
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push({ r, m: morton((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), box, big: bigs.get(r.t + r.id) });
  }
  if (n % 100 === 99) console.error(`${n + 1}/${index.tiles.length} tiles`);
}

// The blocks, kind by kind, then the kinds' directories.
const parts = [{ file: "kinds.0.pack", start: 0 }];
let fh = await open(`${dir}/kinds.0.pack`, "w"), offset = 0;
const write = async (bytes) => {
  if (offset > parts.at(-1).start && offset + bytes.length - parts.at(-1).start > PART_MAX) {
    await fh.close();
    parts.push({ file: `kinds.${parts.length}.pack`, start: offset });
    fh = await open(`${dir}/${parts.at(-1).file}`, "w");
  }
  await fh.write(bytes);
  const at = offset;
  offset += bytes.length;
  return at;
};
const encode = (rs) => {
  const both = encodeTile(rs, 8, { both: true }), a = gz(both.plain), b = gz(both.keysets);
  const c = b.length < a.length ? b : a;
  if (!sameRecords(decodeTile(gunzipSync(c), 8), rs.map(stored))) throw new Error("kinds: round trip differs");
  return c;
};
// A kind's blocks, then its directory, level by level, up to at most ROOT refs.
const ROOT = Number(process.env.ROOT) || 4;
const CAP = Number(process.env.CAP) || 32, CAP_BLOCK = Number(process.env.CAP_BLOCK) || 256;
// What's under a ref, as head columns (js/goblin/columns.js): [types, themes, { key:
// entries }]. Of several: each key's entries together (and "without it", for those
// without the key). A key of more than cap values: "some value" for them all.
const summaryOf = (probes) => {
  let types = 0, themes = 0;
  for (const p of probes) { types |= p[2]; themes |= p[3]; }
  return [types, themes, Object.fromEntries(columnsOf({ probes }))];
};
const merged = (list, cap) => {
  let types = 0, themes = 0;
  const keys = new Set();
  for (const [t, th, cols] of list) { types |= t; themes |= th; for (const k in cols) keys.add(k); }
  const cols = {};
  for (const k of [...keys].sort()) {
    const m = new Map();
    const add = (v, ty, th, nty = ty, nth = th) => {
      let e = m.get(v);
      if (!e) m.set(v, (e = [v, 0, 0, 0, 0]));
      e[1] |= ty; e[2] |= th; e[3] |= nty; e[4] |= nth;
    };
    for (const [t, th, c] of list) for (const e of Object.hasOwn(c, k) ? c[k] : [[null, t, th]]) add(...e);
    let entries = [...m.values()];
    if (entries.filter((e) => typeof e[0] === "string").length > cap) {
      const some = [true, 0, 0, 0, 0];
      entries = entries.filter((e) => { if (typeof e[0] !== "string" && e[0] !== true) return true; for (let i = 1; i < 5; i++) some[i] |= e[i]; return false; });
      entries.push(some);
    }
    cols[k] = entries.map((e) => (e[3] === e[1] && e[4] === e[2] ? e.slice(0, 3) : e));
  }
  return [types, themes, cols];
};
const boxOf = (boxes) => boxes.reduce((b, x) => [Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])], [180, 90, -180, -90]);
let dirBytes = 0;
// refs (a level, in spatial order) -> the kind's top refs.
const treeOf = async (refs) => {
  for (let level = 1; refs.length > ROOT; level++) {
    const up = [];
    let cur = [], n = 0;
    const flush = async () => {
      if (!cur.length) return;
      const bytes = gz(JSON.stringify(cur));
      up.push([boxOf(cur.map((r) => r[0])), await write(bytes), bytes.length, merged(cur.map((r) => r[3]), CAP), level, []]);
      dirBytes += bytes.length;
      cur = [];
      n = 0;
    };
    for (const r of refs) {
      cur.push(r);
      n += JSON.stringify(r).length;
      // (Two refs a piece at least, however big: each level has fewer.)
      if (n >= DIR && cur.length >= 2) await flush();
    }
    await flush();
    refs = up;
  }
  return refs;
};
const kinds = [...byKind.keys()].sort();
const entries = [];
let blocks = 0, blockBytes = 0;
for (const k of kinds) {
  const list = byKind.get(k).sort((a, b) => a.m - b.m);
  const out = [];
  let cur = [], w = 0;
  const flush = async () => {
    if (!cur.length) return;
    const rs = cur.map((x) => x.r);
    const box = cur.reduce((b, x) => [Math.min(b[0], x.box[0]), Math.min(b[1], x.box[1]), Math.max(b[2], x.box[2]), Math.max(b[3], x.box[3])], [180, 90, -180, -90]);
    const bytes = encode(rs);
    out.push([box, await write(bytes), bytes.length, merged([summaryOf(headOf(rs, { keys }).probes)], CAP_BLOCK), 0, cur.flatMap((x) => x.big || [])]);
    blocks++;
    blockBytes += bytes.length;
    cur = [];
    w = 0;
  };
  // (A block stays in one cell of the Morton grid, CELL_BITS a side, 8 by default (~110 km
  // at Ontario's): a rare kind's few records in a province aren't one block, read for any
  // small box in it.)
  const cellOf = (m) => Math.floor(m / 4 ** (16 - CELL_BITS));
  for (const x of list) {
    if (cur.length && cellOf(x.m) !== cellOf(cur[0].m)) await flush();
    cur.push(x);
    w += JSON.stringify(x.r).length;
    if (w >= BLOCK) await flush();
  }
  await flush();
  entries.push([k, await treeOf(out)]);
  byKind.delete(k);
}
await fh.close();
for (const p of packs) await p.fd.close();
const kindsJson = JSON.stringify({ version: 2, parts, kinds: entries });
await writeFile(`${dir}/kinds.json`, kindsJson);
index.kinds = { index: "kinds.json", version: 2 };
await writeFile(`${dir}/index.json`, JSON.stringify(index));
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
console.log(`${kinds.length} kinds, ${blocks} blocks, ${mb(blockBytes)}; directories ${mb(dirBytes)}; kinds.json ${mb(kindsJson.length)} (${mb(gz(kindsJson).length)} gzipped)`);
