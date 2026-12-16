// A by-kind copy of a goblin sidecar's poi, land and routes, and places of any theme (#333, step 3), for queries
// over big boxes: the records grouped by kind (kindOf), each kind's in spatial order, in
// blocks read by byte range, so "hospitals in Ontario" reads the hospitals, not every
// tile's poi. Huge shapes aren't copied: a block points at the tile pack's.
//   node tools/goblin/kinds.mjs SIDECAR_JSON_DIR GOBLIN_DIR
// SIDECAR_JSON_DIR: the JSON tiles GOBLIN_DIR was made from (tools/goblin/themed.mjs),
// read again here the same way, so a block's records are the tiles' own. Writes into
// GOBLIN_DIR kinds.N.pack and kinds.json, and lists them in its index.json ("kinds").
// (A prototype: it holds the records in memory. Ontario takes ~10 GB.)
//
// kinds.json: { parts: [{ file, start }], kinds: [[kind, probes, pieces, block]], others }.
// probes: as a head's (js/goblin/themes.js headOf), for the kind's records; pieces: its
// directory's, [bbox, at, length], each a gzipped JSON list of neighbouring blocks,
// [bbox, at, length, probes, big] (big: its records' huge shapes, [type, id, "g"|"o",
// start in the tile pack, bytes]). A kind of one block has no directory (pieces null):
// block is [bbox, at, length, big].
// others: probes for the records left out (buildings, addresses, points, roads): a
// query they might match reads the tiles.
import { readFile, writeFile, open } from "node:fs/promises";
import { gunzipSync, gzipSync, zstdDecompressSync } from "node:zlib";
import { encodeTile, decodeTile, stored } from "../../js/goblin/codec.js";
import { themeOf, headOf, DESCRIPTIVE, WORD } from "../../js/goblin/themes.js";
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
const canKeep = (k) => !DESCRIPTIVE.test(k) && (!keys || keys.has(k));
const TYPE_BIT = { n: 1, w: 2, r: 4 };

const byKind = new Map(); // kind -> [{ r, m, big }]
const others = new Map(); // kept tags (JSON) -> [kept, stripped keys, types, 1]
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
    if (!inKinds(r)) {
      // (Left out: what a filter might match in them, as a probe would keep it.)
      const kept = {}, stripped = [];
      for (const k of Object.keys(r.tags).sort()) (canKeep(k) && WORD.test(r.tags[k]) ? (kept[k] = r.tags[k]) : stripped.push(k));
      const key = JSON.stringify(kept);
      let p = others.get(key);
      if (!p) others.set(key, (p = [kept, new Set(), 0, 1]));
      for (const k of stripped) p[1].add(k);
      p[2] |= TYPE_BIT[r.t];
      continue;
    }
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
const kinds = [...byKind.keys()].sort();
const dirs = new Map();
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
    out.push([box, await write(bytes), bytes.length, headOf(rs, { keys }).probes, cur.flatMap((x) => x.big || [])]);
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
  dirs.set(k, out);
}
const entries = [];
let dirBytes = 0;
for (const k of kinds) {
  const probes = headOf(byKind.get(k).map((x) => x.r), { keys }).probes;
  const d = dirs.get(k);
  // (A kind of one block: that block, here, without its summary, the kind's own. No
  // directory to read.)
  if (d.length === 1) { const [box, at, length, , big] = d[0]; entries.push([k, probes, null, [box, at, length, big]]); continue; }
  // Else its directory in pieces of neighbouring blocks (in their spatial order), each
  // of about DIR_KB of JSON, and each piece's box: a small box reads only its own.
  const pieces = [];
  let cur = [], n = 0;
  const flush = async () => {
    if (!cur.length) return;
    const box = cur.reduce((b, [x]) => [Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])], [180, 90, -180, -90]);
    const bytes = gz(JSON.stringify(cur));
    pieces.push([box, await write(bytes), bytes.length]);
    dirBytes += bytes.length;
    cur = [];
    n = 0;
  };
  for (const e of d) {
    cur.push(e);
    n += JSON.stringify(e).length;
    if (n >= DIR) await flush();
  }
  await flush();
  entries.push([k, probes, pieces, null]);
}
await fh.close();
for (const p of packs) await p.fd.close();
const othersProbes = [...others.values()].map(([kept, stripped, types, themes]) => [kept, [...stripped].sort(), types, themes]);
const kindsJson = JSON.stringify({ parts, kinds: entries, others: othersProbes });
await writeFile(`${dir}/kinds.json`, kindsJson);
index.kinds = { index: "kinds.json" };
await writeFile(`${dir}/index.json`, JSON.stringify(index));
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
console.log(`${kinds.length} kinds, ${blocks} blocks, ${mb(blockBytes)}; directories ${mb(dirBytes)}; kinds.json ${mb(kindsJson.length)} (${mb(gz(kindsJson).length)} gzipped), others ${othersProbes.length} probes`);
