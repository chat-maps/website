// A by-kind copy of a goblin sidecar's poi, land and routes (#333, step 3), for queries
// over big boxes: the records grouped by kind (kindsOf), each kind's in spatial order, in
// blocks read by byte range, so "hospitals in Ontario" reads the hospitals, not every
// tile's poi. Huge shapes aren't copied: a block points at the tile pack's. (The other
// themes a query reads from the tiles, as ever: their heads or columns say which.)
//   node tools/goblin/kinds.mjs SIDECAR_DIR GOBLIN_DIR
//   COPY=areas node tools/goblin/kinds.mjs SIDECAR_DIR GOBLIN_DIR (the named areas')
// SIDECAR_DIR: the tiles GOBLIN_DIR was made from (tools/goblin/themed.mjs),
// read again here the same way, so a block's records are the tiles' own. Writes into
// GOBLIN_DIR kinds.N.pack and kinds.json, and lists them in its index.json ("kinds").
// In two passes, by JOBS worker threads (default: one per core): the tiles' records, split
// by where they are (a cell of SPLIT_BITS a side, 8 by default, as goblin-rs) into TMP_DIR (GOBLIN_DIR/
// kinds.tmp by default; about a tenth of the records' JSON), then cell by cell, in Morton
// order, each kind's in order, in blocks. So it holds a cell's records at a time, not all.
//
// kinds.json: { version: 3, parts: [{ file, start }] (as written, the starts alone:
// js/goblin/parts.js), kinds: their names, in order, refs }: the top of a tree over the
// kinds' trees (TOP refs at most), in the kinds' order. (COPY=areas: version 2, no kinds.)
// A ref: [bbox, at, length, summary, level, big(, base, dirBase(, names))]. names, in
// kinds.json's tree: the kinds under it, [first, last] (version 3, #442). at: from base (a
// block's) or dirBase (a directory piece's), its own if it has them (a kind's top refs:
// where its blocks and its directory start), else its list's (kinds.json's: 0). Level 0:
// a block, gzipped records
// (big: their huge shapes, [type, id, "g"|"o", start in the tile pack, bytes]); else a
// piece of a directory, a gzipped JSON list of neighbouring refs a level down. summary:
// of the records under it, as head columns (js/goblin/columns.js), [types, themes,
// { key: entries }], of at most CAP_BLOCK (a block's) or CAP (a directory's) values a
// key: past that, "some value"; written with the keys of the same entries together
// (tools/goblin/kindtree.mjs compact). A kind's tree: up to ROOT refs.
// (tools/goblin-rs does the same, byte for byte, in about a third of the time and a
// seventh of the memory (BC): goblin-rs kinds SIDECAR_DIR GOBLIN_DIR. CI checks that
// both agree.)
import { readFile, writeFile, open, mkdir, readdir, rm, appendFile, stat } from "node:fs/promises";
import { gunzipSync, gzipSync, zstdDecompressSync, createGunzip } from "node:zlib";
import { availableParallelism } from "node:os";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { encodeTile, decodeTile, stored, PACK_CODEC } from "../../js/goblin/codec.js";
import { headOf } from "../../js/goblin/themes.js";
import { kindWriter, morton, summaryOf, treeOf, written, OPTIONS } from "./kindtree.mjs";
import { inKinds, kindsOf } from "../../js/goblin/kinds.js";
import { queryKeys } from "./keys.mjs";
import { onGrid } from "./grid.mjs";
import { decodeRecords } from "./recbin.mjs";
import { isBig } from "./big.mjs";
import { simplified } from "./simplify.mjs";
import { sameRecords } from "./same.mjs";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { PART_MAX as DEFAULT_PART_MAX, writtenParts } from "../../js/goblin/parts.js";

const [src, dir] = isMainThread ? process.argv.slice(2) : workerData.args;
// COPY=areas: the named-areas copy instead (#383): every theme's named areas, one kind,
// in spatial order, so "what's this in?" round scattered points reads a few blocks, not
// a block of each kind of area at each (areas.N.pack, areas.json, index.json's "areas").
// A huge one has its outline simplified beside it, and that's error after its huge
// shapes' entries (tools/goblin/simplify.mjs): query's coarse reads it only near its edge.
const AREAS = process.env.COPY === "areas";
const STEM = AREAS ? "areas" : "kinds";
const TMP = process.env.TMP_DIR || `${dir}/${STEM}.tmp`;
const SPLIT_BITS = Number(process.env.SPLIT_BITS ?? 8);
const JOBS = Math.max(1, +(process.env.JOBS || availableParallelism()));
const PART_MAX = +(process.env.PART_MAX || DEFAULT_PART_MAX);
const keys = process.env.KEYS === "all" ? null : queryKeys();
// (The by-kind copy's directory pieces: 256 KB of JSON, about; the named areas', 1 MB.)
const options = { ...OPTIONS, dir: (Number(process.env.DIR_KB) || (AREAS ? 1024 : 256)) * 1024 };
// (The by-kind copy's kinds.json, version 3: its kinds' names (#442); the named areas', 2.)
const VERSION = AREAS ? 2 : 3;
const gz = (b) => gzipSync(b, { level: 9 });
const index = readIndex(dir);
const codec = PACK_CODEC[index.format]; // (the tiles' own version, as the app reads both with it)
if (!(codec >= 8)) throw new Error(`kinds: ${dir}: format ${index.format}: goblin-9 or later only`);
const cellOf = (m) => Math.floor(m / 4 ** (16 - SPLIT_BITS));

// A named area, for COPY=areas: named, its shape a polygon (or an outline, or huge,
// read apart: an outline, mostly).
const POLYGONS = new Set(["Polygon", "MultiPolygon"]);
const namedArea = (r, huge) => typeof r.tags.name === "string" && !!r.tags.name.trim() && (POLYGONS.has(r.g?.type) || !!r.o || huge);

// A named area's "kind" in it: its size, the zoom of a tile it'd fit, in classes of two
// zooms (4 to 14): a block of small areas isn't stretched round a big one's box, read
// for every point near it.
const sizeClass = (b) => {
  const z = Math.floor(Math.log2(360 / Math.max(b[2] - b[0], (b[3] - b[1]) * 2, 1e-9)));
  return `areas z${String(Math.min(14, Math.max(4, z - (z % 2)))).padStart(2, "0")}`;
};

// ---------- pass 1: a tile's records, by cell ----------
// A line a record: [kind, morton, tile, n, box, big] TAB its JSON.
async function split(k, packs, out) {
  const srcIndex = split.src ||= readIndex(src);
  const ext = srcIndex.tileExt || "json.gz";
  const t = index.tiles[k];
  const file = await readFile(`${src}/tiles/${t.tip}.${ext}`);
  const bytes = ext.endsWith(".zst") ? zstdDecompressSync(file) : gunzipSync(file);
  const raw = ext.startsWith("rec.") ? decodeRecords(bytes) : JSON.parse(bytes.toString());
  const all = process.env.GRID === "1" ? raw : onGrid(raw, { coarse: 0, fine: 0, square: 0 });
  // The tile's huge shapes, where the pack has them: type + id -> [[type, id, kind, start, bytes]].
  let part = packs[0];
  for (const p of packs) if (p.start <= t.offset) part = p;
  const buf = Buffer.alloc(t.head);
  await part.fd.read(buf, 0, t.head, t.offset - part.start);
  const head = JSON.parse(gunzipSync(buf).toString());
  const end = t.offset + t.head + (t.wayNames || 0) + t.chunks.reduce((a, c) => a + c, 0);
  const bigs = new Map();
  for (const [type, id, kind, at, length] of head.big || []) {
    if (!bigs.has(type + id)) bigs.set(type + id, []);
    bigs.get(type + id).push([type, id, kind, end + at, length]);
  }
  all.forEach((r0, n) => {
    let r = r0;
    for (const kind of ["g", "o"]) {
      if (!r[kind] || !isBig(r[kind])) continue;
      r = { ...r };
      delete r[kind];
      if (kind === "g") delete r.sq;
    }
    if (AREAS ? !namedArea(r0, bigs.has(r0.t + r0.id)) : !inKinds(r)) return;
    // (COPY=areas: a huge outline simplified beside it, and its error, in metres, after
    // its huge shapes' entries: "what's it in?" reads the outline only near its edge.)
    let huge = bigs.get(r.t + r.id) || null;
    if (AREAS && huge && !r.o) {
      const kinds = huge.map((b) => b[2]);
      const full = kinds.includes("o") ? r0.o : POLYGONS.has(r0.g?.type) && kinds.includes("g") ? r0.g : null;
      const s = full && simplified(full);
      if (s) { r = { ...r, o: s.g }; huge = huge.map((b) => [...b, s.tol]); }
    }
    // (Its box as the tiles keep it: stored's, from its shape, else its point.)
    const box = stored(r).b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]);
    if (!box) return; // (an empty shape: never found)
    const m = morton((box[0] + box[2]) / 2, (box[1] + box[3]) / 2);
    const c = cellOf(m);
    if (!out.has(c)) out.set(c, []);
    // (Filed under each of its kinds, #442.)
    const json = JSON.stringify(r);
    for (const kind of AREAS ? [sizeClass(box)] : kindsOf(r)) out.get(c).push(`${JSON.stringify([kind, m, k, n, box, huge])}\t${json}\n`);
  });
}

// ---------- pass 2: a block's bytes and summary ----------
const encode = (lines) => {
  const rs = lines.map((l) => JSON.parse(l));
  const both = encodeTile(rs, codec, { both: true }), a = gz(both.plain), b = gz(both.keysets);
  const c = b.length < a.length ? b : a;
  if (!sameRecords(decodeTile(gunzipSync(c), codec), rs.map(stored))) throw new Error("kinds: round trip differs");
  return { bytes: c, summary: summaryOf(headOf(rs, { keys }).probes) };
};

if (!isMainThread) {
  const { role, me } = workerData;
  if (role === "split") {
    const packs = (index.parts || [{ file: index.pack, start: 0 }]).map((p) => ({ ...p }));
    for (const p of packs) p.fd = await open(`${dir}/${p.file}`);
    const next = new Int32Array(workerData.next);
    let out = new Map(), size = 0;
    const flush = async () => {
      for (const [c, lines] of out) await appendFile(`${TMP}/${c}.${me}`, gzipSync(lines.join(""), { level: 1 }));
      out = new Map();
      size = 0;
    };
    for (let k; (k = Atomics.add(next, 0, 1)) < index.tiles.length; ) {
      await split(k, packs, out);
      size = [...out.values()].reduce((n, l) => n + l.length, 0);
      if (size > 200000) await flush();
      if (k % 100 === 99) parentPort.postMessage({ progress: k + 1 });
    }
    await flush();
  } else parentPort.on("message", ({ id, lines }) => {
    const { bytes, summary } = encode(lines);
    parentPort.postMessage({ id, bytes, summary }, [bytes.buffer]);
  });
} else {
  if (!index.parts && !index.pack) throw new Error("kinds: a packed sidecar only");
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  const workers = (role, extra = {}) => Array.from({ length: JOBS }, (_, me) => new Worker(new URL(import.meta.url), { workerData: { args: [src, dir], role, me, ...extra }, resourceLimits: { maxYoungGenerationSizeMb: 192 } }));
  const ended = (w) => new Promise((ok, no) => { w.on("error", no); w.on("exit", (code) => (code === 0 ? ok() : no(new Error(`worker exited ${code}`)))); });
  const next = new SharedArrayBuffer(4);
  const splitters = workers("split", { next });
  for (const w of splitters) w.on("message", (m) => { if (m.progress) console.error(`${m.progress}/${index.tiles.length} tiles`); });
  await Promise.all(splitters.map(ended));

  // Each kind's blocks and directory in a file of its own (in the order they're given
  // out, whatever order they're encoded in), its offsets from its start; then the pack:
  // the kinds' files one after another, and the tree over them.
  const kindFiles = new Map(); // kind + its blocks or directory -> { file, size, ends }
  let chain = Promise.resolve();
  // (bytes: or a promise of them: written in the order given, the same file each time.)
  const writeTo = (kind, what) => (bytesOrPromise) => {
    const p = chain.then(async () => {
      const bytes = await bytesOrPromise;
      let f = kindFiles.get(kind + what);
      if (!f) kindFiles.set(kind + what, (f = { file: `${TMP}/k${kindFiles.size}`, size: 0, ends: [] }));
      await appendFile(f.file, bytes);
      const at = f.size;
      f.size += bytes.length;
      f.ends.push(f.size);
      return at;
    });
    chain = p;
    return p;
  };
  // Blocks encoded by the workers, at most a few each at a time.
  const encoders = workers("encode");
  const pending = new Map();
  let ids = 0, free = null;
  for (const w of encoders) w.on("message", ({ id, bytes, summary }) => {
    const { ok } = pending.get(id);
    pending.delete(id);
    ok({ bytes: Buffer.from(bytes), summary });
    free?.();
  });
  for (const w of encoders) w.on("error", (err) => { console.error(err); process.exit(1); });
  const block = async (lines, write) => {
    while (pending.size >= 4 * JOBS) await new Promise((ok) => (free = ok));
    const id = ids++;
    const got = new Promise((ok) => pending.set(id, { ok }));
    encoders[id % JOBS].postMessage({ id, lines });
    const at = write(got.then(({ bytes }) => bytes));
    return { done: Promise.all([at, got]).then(([at, { bytes, summary }]) => [at, bytes.length, summary]) };
  };
  const stats = {};
  const kinds = new Map(); // kind -> its writer
  const files = await readdir(TMP);
  let split = 0, most = new Map();
  for (const f of files) { const { size } = await stat(`${TMP}/${f}`); split += size; const c = f.split(".")[0]; most.set(c, (most.get(c) || 0) + size); }
  console.error(`split: ${(split / 1e6).toFixed(0)} MB in ${most.size} cells, the most ${(Math.max(...most.values()) / 1e6).toFixed(0)} MB (gzipped)`);
  // A cell's records, by kind, in order. (A cell of more than CELL_MAX of them gzipped:
  // its four quarters instead, in their Morton order, split on disk; so a dense city's
  // cell doesn't have to fit in memory.)
  const CELL_MAX = +(process.env.CELL_MAX || 64e6);
  const sizeOf = async (list) => { let n = 0; for (const f of list) n += (await stat(f)).size; return n; };
  const linesOf = async function* (f) { for await (const line of createInterface({ input: createReadStream(f).pipe(createGunzip()), crlfDelay: Infinity })) if (line) yield line; };
  let subs = 0;
  const cell = async (list, bits) => {
    if (bits < 16 && (await sizeOf(list)) > CELL_MAX) {
      const quarters = [[], [], [], []].map(() => ({ file: `${TMP}/q${subs++}`, lines: [], n: 0 }));
      const flush = async (q) => { if (q.lines.length) await appendFile(q.file, gzipSync(q.lines.join(""), { level: 1 })); q.lines = []; q.n = 0; };
      for (const f of list) {
        for await (const line of linesOf(f)) {
          const m = JSON.parse(line.slice(0, line.indexOf("\t")))[1];
          const q = quarters[Math.floor(m / 4 ** (16 - bits - 1)) % 4];
          q.lines.push(`${line}\n`);
          if ((q.n += line.length) > 16e6) await flush(q);
        }
        await rm(f);
      }
      for (const q of quarters) { await flush(q); if (await stat(q.file).catch(() => null)) await cell([q.file], bits + 1); }
      return;
    }
    const recs = [];
    for (const f of list) {
      for (const line of gunzipSync(await readFile(f)).toString().split("\n")) {
        if (!line) continue;
        const tab = line.indexOf("\t");
        recs.push([JSON.parse(line.slice(0, tab)), line.slice(tab + 1)]);
      }
      await rm(f);
    }
    // (By kind, then where, then the tiles' order: the same copy each time.)
    recs.sort(([a], [b]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2] || a[3] - b[3]));
    for (const [[kind, m, , , box, big], json] of recs) {
      if (!kinds.has(kind)) {
        const blocks = writeTo(kind, "\tb");
        kinds.set(kind, kindWriter({ block: (lines) => block(lines, blocks), write: writeTo(kind, "\td"), gz, stats, options }));
      }
      await kinds.get(kind).add(json, m, box, big, json.length);
    }
  };
  const cells = [...new Set(files.map((f) => +f.split(".")[0]))].sort((a, b) => a - b);
  for (const c of cells) await cell(files.filter((f) => f.startsWith(`${c}.`)).map((f) => `${TMP}/${f}`), SPLIT_BITS);
  if (subs) console.error(`${subs / 4} cells split again`);
  const roots = new Map();
  for (const k of [...kinds.keys()].sort()) roots.set(k, await kinds.get(k).finish());
  await chain;
  for (const w of encoders) await w.terminate();
  // The pack: each kind's file, in parts of at most PART_MAX (split between its pieces),
  // its top refs given its start; then the tree over them all, in the kinds' order.
  const parts = [{ file: `${STEM}.0.pack`, start: 0 }];
  let fh = await open(`${dir}/${STEM}.0.pack`, "w"), offset = 0;
  const append = async (bytes) => {
    if (offset > parts.at(-1).start && offset + bytes.length - parts.at(-1).start > PART_MAX) {
      await fh.close();
      parts.push({ file: `${STEM}.${parts.length}.pack`, start: offset });
      fh = await open(`${dir}/${parts.at(-1).file}`, "w");
    }
    await fh.write(bytes);
    const at = offset;
    offset += bytes.length;
    return at;
  };
  const all = [];
  const copy = async (f) => {
    const from = await open(f.file);
    let at = 0;
    for (const end of f.ends) {
      const buf = Buffer.alloc(end - at);
      await from.read(buf, 0, buf.length, at);
      await append(buf);
      at = end;
    }
    await from.close();
    await rm(f.file);
  };
  const names = [...roots.keys()];
  let i = -1;
  for (const [k, refs] of roots) {
    i++;
    const base = offset;
    if (kindFiles.has(k + "\tb")) await copy(kindFiles.get(k + "\tb"));
    const dirBase = offset;
    if (kindFiles.has(k + "\td")) await copy(kindFiles.get(k + "\td"));
    for (const r of refs) all.push([...r.slice(0, 6), base, dirBase, ...(AREAS ? [] : [[i, i]])]);
  }
  // (Version 3: a piece's ref its kinds, [first, last]: its refs are in the kinds' order.)
  const extra = AREAS ? null : (list) => [0, 0, [list[0][8][0], list.at(-1)[8][1]]];
  const top = await treeOf(all, { write: append, gz, stats, options, root: options.top, extra });
  await fh.close();
  await rm(TMP, { recursive: true, force: true });
  const kindsJson = JSON.stringify({ version: VERSION, parts: writtenParts(parts, STEM), ...(!AREAS && { kinds: names }), refs: top.map((r) => written(r, !AREAS)) });
  await writeFile(`${dir}/${STEM}.json`, kindsJson);
  index[STEM] = { index: `${STEM}.json`, version: VERSION };
  writeIndex(dir, index);
  const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
  console.log(`${roots.size} kinds, ${stats.blocks} blocks, ${mb(stats.blockBytes)}; directories ${mb(stats.dirBytes || 0)}; ${STEM}.json ${mb(kindsJson.length)} (${mb(gz(kindsJson).length)} gzipped)`);
}
