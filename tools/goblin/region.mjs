// A region's cut of a build (#592): what the map needs to answer anything in a box,
// copied to a folder of the files' own layout, read as they are.
//   node tools/goblin/region.mjs [BUILD] w,s,e,n OUT
//   node tools/goblin/region.mjs [BUILD] --place "United States" OUT   (or Q30, or r148838)
// A place's cut: of its outline's parts' boxes (those that overlap made one: index.json's
// region.boxes), the tiles its outline meets (region.tiles, where each starts in the pack),
// not every tile of its box: Canada's is 973 MB, not 1,655. Its place index is of all the
// boxes' one box.
// BUILD: a build's URL (https://files.furfle.com/site/goblin/planet-20261219) or its name; left
// out, the live one (js/shared/live.js).
// Then: node tools/serve.mjs 8000 --goblins DIR (OUT's folder), and /map?cut=/goblins/<name>.
//
// How: the reader (js/goblin/index.js cut) reads what any query in the box would: every
// theme of every tile the box meets, and the huge shapes of what may be in it: those whose
// box meets it, less those whose coarse outline (#905) doesn't reach it, which the cut has
// only the outline of (index.json's region.left). Each range
// it reads is written where it is in the build's file. The files are sparse: what isn't
// read is a hole, no disk. region.json says which ranges each file has.
// The cut's index.json is the build's, with `region`: the reader then cuts a query's box to it. Its by-kind
// copy, head columns (#1057) and files of where each OSM id is (#1053) are made here, by
// goblin-rs, of the cut's own (cutCopy, cutColumns, cutIds); without goblin-rs (--no-names
// --no-copy), it has none.
// With them (js/shared/cut.js): a place index of the places whose box meets the box (places/:
// data-places' regionIndex builds it from the published cell file, read by range), and of
// the boundary file (boundaries/) the outlines the box meets (its own
// spatial index says, read as the browser reads it) and the id index's pages for them.
// And a name index of its own (names/: goblin-rs names on the cut, with BBOX; js/shared/cut.js
// reads it for pins): the planet's is 24 GB, sorted by name. Its street crossings ("king and
// university") are found in its tiles, as the build finds them in the GOB. Its ranks the build's, from its name index's
// qrank.bin (#596: cutQrank), where it has one; else QRANK's file, or none.
import { mkdir, open, writeFile, readFile, readdir, stat, appendFile, rm, rename, chmod } from "node:fs/promises";
import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openGoblin } from "../../js/goblin/index.js";
import { boundaryOf, searchPlaces, BOUNDARIES } from "../../js/lib/data-places.js";
import { regionIndex } from "@cldellow/places/region";
import { PLACES } from "../../js/shared/places.js";
import { qrankIn } from "../../js/goblin/qrank.js";
import { reaches } from "../../js/goblin/reach.js";
import { LIVE_GOBLIN, LIVE_NAMES } from "../../js/shared/live.js";
import { decodeRoot } from "../../js/goblin/kindsroot.js";
import { unpack } from "../../js/goblin/unpack.js";
import { partsOf, partAt } from "../../js/goblin/parts.js";
import { cellOf } from "../../js/goblin/tilesbin.js";
import { writePieces } from "./kindspieces.mjs";

const BUILDS = "https://files.furfle.com/site/goblin";

const rangeOf = (init) => {
  const h = init?.headers;
  const v = h instanceof Headers ? h.get("range") : h?.Range ?? h?.range;
  return /^bytes=(\d+)-(\d+)$/.exec(v || "");
};

// (Retried: a dropped connection, a 5xx or 429, a range answered with the whole file (#742),
// or IDLE ms with no byte (a connection that stalls: Node's own limit is 5 minutes), up to
// TRIES times, waiting 1 s, 2 s, 4 s... between. Its body read whole, so a stall in it is
// one too.)
const TRIES = 6, IDLE = 30000;
export function retrying(fetchFn, { tries = TRIES, idle = IDLE, wait = (n) => 1000 * 2 ** n, log = (m) => process.stderr.write(`\n${m}\n`) } = {}) {
  return async (url, init) => {
    for (let n = 0; ; n++) {
      let why;
      const stop = new AbortController();
      let timer;
      const quiet = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error(`nothing for ${idle / 1000} s`)), idle); };
      try {
        quiet();
        const signal = init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
        const res = await fetchFn(url, { ...init, signal });
        if (res.status < 500 && res.status !== 429 && !(rangeOf(init) && res.status === 200)) {
          const parts = [];
          if (res.body) {
            const reader = res.body.getReader();
            const gone = new Promise((_, no) => stop.signal.addEventListener("abort", () => no(stop.signal.reason), { once: true }));
            for (;;) {
              const { done, value } = await Promise.race([reader.read(), gone]);
              if (done) break;
              parts.push(value);
              quiet();
            }
          }
          clearTimeout(timer);
          return new Response(res.body ? new Blob(parts) : null, { status: res.status, statusText: res.statusText, headers: res.headers });
        }
        clearTimeout(timer);
        why = `HTTP ${res.status}`;
        await res.body?.cancel().catch(() => {});
      } catch (e) {
        clearTimeout(timer);
        if (init?.signal?.aborted) throw e;
        why = stop.signal.aborted ? stop.signal.reason.message : e.cause?.code || e.message;
      }
      if (n + 1 >= tries) throw new Error(`region: ${url}: ${why}, ${tries} times`);
      log(`region: ${url}: ${why}; again in ${wait(n) / 1000} s`);
      await new Promise((r) => setTimeout(r, wait(n)));
    }
  };
}

// Ranges of a file, sorted, none touching: add one, and whether one is all in them.
class Ranges {
  list = [];
  add(s, l) {
    let e = s + l, i = 0;
    while (i < this.list.length && this.list[i][0] + this.list[i][1] < s) i++;
    let j = i;
    while (j < this.list.length && this.list[j][0] <= e) { s = Math.min(s, this.list[j][0]); e = Math.max(e, this.list[j][0] + this.list[j][1]); j++; }
    this.list.splice(i, j - i, [s, e - s]);
  }
  has(s, l) {
    let lo = 0, hi = this.list.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, [a, n] = this.list[m];
      if (a + n < s + l) lo = m + 1;
      else if (a > s) hi = m - 1;
      else return true;
    }
    return false;
  }
}

/** Cuts `bbox` out of the build at `base` into the folder `out`, with the place index and
 *  boundaries (null for none): { files, bytes, tiles, outlines, left }. */
export async function cutRegion(base, bbox, out, { fetch: plainFetch = globalThis.fetch, places = PLACES, boundaries = BOUNDARIES, outline = null, place = null, onProgress, retry = {}, goblinRs = null, byKind = true } = {}) {
  const fetchFn = retry ? retrying(plainFetch, retry) : plainFetch;
  // (A place's: its outline's parts' boxes, and bbox theirs.)
  const boxes = outline ? partBoxes(outline) : null;
  if (boxes) bbox = unionOf(boxes);
  const r = await fetchFn(`${base}/index.json`);
  if (!r.ok) throw new Error(`region: ${base}/index.json: HTTP ${r.status}`);
  const index = await r.json();
  if (index.region) throw new Error(`region: ${base} is a region's cut already`);
  await mkdir(out, { recursive: true });
  // Resumable: each range written is noted in OUT/.cut-progress, a line apiece once it's in
  // its file (a crash of the process loses none; of the machine, maybe the last few), so a
  // cut stopped part way, run again, reads what it has from the disk. Not over a cut of
  // another build. Done, it goes: region.json says the same.
  const journal = join(out, ".cut-progress");
  const had = new Map(); // file -> Ranges
  const whole = new Set();
  const note = (file, s, l, all) => { if (!had.has(file)) had.set(file, new Ranges()); had.get(file).add(s, l); if (all) whole.add(file); };
  const of = { of: base, guid: index.source?.guid ?? null };
  const lines = await readFile(journal, "utf8").then((t) => t.split("\n"), () => null);
  if (lines) {
    const head = (() => { try { return JSON.parse(lines[0]); } catch { return null; } })();
    if (head?.of !== of.of || head?.guid !== of.guid) throw new Error(`region: ${out} is part of a cut of ${head?.of ?? "another build"}: remove it, or cut to another folder`);
    for (const l of lines.slice(1)) { try { const [f, a, n, all] = JSON.parse(l); note(f, a, n, all); } catch {} }
  } else {
    const done = await readFile(join(out, "region.json"), "utf8").then(JSON.parse, () => null);
    if (done && (done.of !== of.of || done.source?.guid !== of.guid)) throw new Error(`region: ${out} holds a cut of ${done.of}: remove it, or cut to another folder`);
    await writeFile(journal, JSON.stringify(of) + "\n");
    // (A cut done before: its ranges, from region.json.)
    if (done) for (const [f, list] of Object.entries(done.files)) for (const [a, n] of list) { note(f, a, n, false); await appendFile(journal, JSON.stringify([f, a, n]) + "\n"); }
  }
  const fromDisk = async (file, s, l) => {
    const h = await open(join(out, file), "r");
    try { const b = new Uint8Array(l); await h.read(b, 0, l, s); return b; } finally { await h.close(); }
  };
  const kept = new Map(); // file -> [[start, length]]
  const handles = new Map();
  const handle = async (file) => {
    if (!handles.has(file)) handles.set(file, (async () => { const p = join(out, file); await mkdir(dirname(p), { recursive: true }); await writeFile(p, "", { flag: "a" }); return open(p, "r+"); })());
    return handles.get(file);
  };
  const keep = async (file, start, bytes, all = false) => {
    if (!had.get(file)?.has(start, bytes.length) || (all && !whole.has(file))) {
      await (await handle(file)).write(bytes, 0, bytes.length, start);
      note(file, start, bytes.length, all);
      await appendFile(journal, JSON.stringify([file, start, bytes.length, ...(all ? [true] : [])]) + "\n");
    }
    if (!kept.has(file)) kept.set(file, []);
    kept.get(file).push([start, bytes.length]);
  };
  // A whole file of the build's (its tiles' list, parts, a dictionary): from the disk if a run
  // before had it.
  const wholeFile = async (file) => {
    if (whole.has(file)) {
      const h = await handle(file);
      const { size } = await h.stat();
      kept.set(file, [...(kept.get(file) || []), [0, size]]);
      return;
    }
    const res = await fetchFn(`${base}/${file}`);
    if (!res.ok) throw new Error(`region: ${base}/${file}: HTTP ${res.status}`);
    await keep(file, 0, new Uint8Array(await res.arrayBuffer()), true);
  };
  // Where each file read goes in the cut: the build's at its top, the boundaries' in theirs.
  const mounts = [[`${base}/`, ""], ...(boundaries ? [[boundaries, "boundaries/"]] : [])];
  const recording = async (url, init) => {
    const range = rangeOf(init);
    const mount = mounts.find(([m]) => String(url).startsWith(m));
    if (range && mount) {
      const file = mount[1] + String(url).slice(mount[0].length).split("?")[0], s = Number(range[1]), l = Number(range[2]) - s + 1;
      if (had.get(file)?.has(s, l)) {
        const bytes = await fromDisk(file, s, l);
        await keep(file, s, bytes);
        return new Response(bytes, { status: 206 });
      }
    }
    const res = await fetchFn(url, init);
    if (!res.ok || !range || !mount) return res;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const start = Number(range[1]), length = Number(range[2]) - start + 1;
    if (res.status !== 206 || bytes.length !== length) throw new Error(`region: ${url}: ${bytes.length} bytes, not ${length}`);
    await keep(mount[1] + String(url).slice(mount[0].length).split("?")[0], start, bytes);
    return new Response(bytes, { status: 206, headers: res.headers });
  };
  // The tiles alone: no head columns, no copies (they'd be read too, and aren't kept).
  const g = await openGoblin(base, { fetch: recording, columns: Infinity, kinds: Infinity });
  // (left: huge shapes whose coarse outline misses the box, #905: that outline alone.)
  const meets = outline ? outlineMeets(outline) : null;
  let { tiles, left, starts, heads, tileParts, bigs } = await g.cut(bbox, onProgress, boxes ? { boxes, meets } : {});
  // The tiles' list, whole, where it's a file of its own (2 MB for the planet): the reader
  // reads its pieces, but goblin-rs names it.
  if (index.tiles && !Array.isArray(index.tiles) && index.tiles.file) await wholeFile(index.tiles.file);
  // And the pack's parts' starts, where they're a file of their own (#584: tiles.parts.json):
  // the reader has its tiles' from their pieces, goblin-rs names reads them all.
  if (index.parts?.file) await wholeFile(index.parts.file);
  // (Its pieces' dictionaries, #931: all, 32 kB each.)
  for (const id of new Set(Object.values(index.dictionaries || {}))) await wholeFile(`dicts/${id}.zdict`);
  if (places) {
    // (Not the whole index, 37 MB: the region's places alone, a few kB for a city. A place's: those
    // that meet its parts' boxes, not what's between them, #1146: the US's 3 MB, not 33.)
    const { bytes, name, pointer } = await regionIndex(boxes || bbox, { index: places, fetch: fetchFn });
    await keep(`places/${name}`, 0, bytes);
    // (Its file named from where the pointer is: js/shared/places.js.)
    await writeFile(join(out, "places/latest.json"), JSON.stringify(pointer, null, 1) + "\n");
    onProgress?.({ phase: "places", done: 1, total: 1 });
  }
  let outlines = 0;
  if (boundaries) {
    const res = await fetchFn(`${boundaries}boundaries.json`);
    if (!res.ok) throw new Error(`region: ${boundaries}boundaries.json: HTTP ${res.status}`);
    const pointer = await res.json();
    await mkdir(join(out, "boundaries"), { recursive: true });
    await writeFile(join(out, "boundaries/boundaries.json"), JSON.stringify(pointer));
    // The outlines the box meets, by the file's spatial index (flatgeobuf's reader, as the
    // census plugin's: it reads with the global fetch).
    await import("../../js/lib/flatgeobuf-geojson.min.js");
    const ids = new Set();
    const real = globalThis.fetch;
    globalThis.fetch = recording;
    try {
      for (const b of boxes || [bbox]) {
        const rect = { minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] };
        for await (const f of globalThis.flatgeobuf.deserialize(`${boundaries}${pointer.fgb}`, { rect })) {
          // (A place's: only those whose box meets its outline, not just its parts' boxes.)
          if (meets && !meets(boxOf(f.geometry))) continue;
          ids.add(f.properties.osm);
        }
      }
    } finally { globalThis.fetch = real; }
    // Each as the app looks it up: its line of the id index, then its bytes.
    let k = 0;
    const list = [...ids];
    await Promise.all(Array.from({ length: 32 }, async () => {
      while (k < list.length) {
        const id = list[k++];
        await boundaryOf(id, { fetch: recording, base: boundaries });
        onProgress?.({ phase: "outlines", done: ++outlines, total: list.length });
      }
    }));
  }
  // The by-kind copy (#1060): its blocks that meet the region, from the build's list for cuts
  // (kinds.cut.N.bin), kept where the build has them, and trees over them made here (goblin-rs
  // kindscut, as the build makes its own). A build before it, or without goblin-rs: none.
  const copy = goblinRs && byKind && index.kinds?.cut && index.kinds.root ? await cutCopy(base, index, out, { fetchFn, recording, inCut: meets || ((b) => overlap(b, bbox)), bin: goblinRs, onProgress, reader: g, bbox, boxes, done: bigs }) : null;
  for (const h of handles.values()) await (await h).close();
  // (Not the build's relations.bin, #685, nor ways.bin and nodes.bin, #798: its own, of its tiles.)
  const { columns, kinds, relations, ways, nodes, ...rest } = index;
  // (The huge shapes kept as their outline alone: the tiles', and the copy's blocks'.)
  if (copy) left = [...new Set([...left, ...copy.left])].sort();
  const made = { ...rest, ...(copy && { kinds: { version: 3, root: copy.root, ...(copy.tags && { tags: copy.tags }) } }), region: { bbox, ...(boxes && { boxes, tiles: starts }), ...(place && { place }), of: base, made: new Date().toISOString(), ...(left.length && { left }) } };
  const writeIndex = () => writeFile(join(out, "index.json"), JSON.stringify(made));
  await writeIndex();
  const cols = goblinRs && columns && heads.length ? await cutColumns(out, heads, goblinRs, onProgress) : null;
  if (cols) {
    made.columns = cols.columns;
    await writeIndex();
  }
  const ids = goblinRs && tileParts.length ? await cutIds(out, tileParts, goblinRs, onProgress) : null;
  if (ids) {
    Object.assign(made, ids.ids);
    await writeIndex();
  }
  // (The files made here: whole, so a rerun's journal has them as they are.)
  for (const [file, size] of [...(copy?.made || []), ...(cols?.made || []), ...(ids?.made || [])]) kept.set(file, [[0, size]]);
  const files = {};
  let bytes = 0;
  for (const [file, list] of [...kept].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    files[file] = merge(list);
    bytes += files[file].reduce((n, [, l]) => n + l, 0);
  }
  await writeFile(join(out, "region.json"), JSON.stringify({ of: base, bbox, ...(boxes && { boxes }), ...(place && { place }), source: index.source, ...(places && { places }), ...(boundaries && { boundaries }), bytes, files }, null, 1) + "\n");
  await rm(journal, { force: true });
  return { files: Object.keys(files).length, bytes, tiles, outlines, left: left.length, bbox, boxes, ...(copy && { copy: { blocks: copy.blocks, kinds: copy.kinds, shapes: copy.shapes, shapeBytes: copy.shapeBytes } }), ...(cols && { columnBytes: cols.made.reduce((n, [, size]) => n + size, 0) }) };
}

/** A cut's head columns (#1057), as the live build's, of its tiles alone: made by goblin-rs
 *  columns from their heads, on the disk by now, under the build's numbers for them (heads:
 *  [number, offset, head's length]). { columns: index.json's, made: [[file, size]] }. (Not the
 *  build's own blocks: each has a key's lines for thousands of tiles.) */
async function cutColumns(out, heads, bin, onProgress) {
  onProgress?.({ phase: "head columns", done: 0, total: 1 });
  const tmp = join(out, "columns.tmp"), list = join(tmp, "tiles.json");
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  await writeFile(list, JSON.stringify(heads));
  execFileSync(bin, ["columns", out, tmp], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, COLUMNS_TILES: list } });
  const { columns } = JSON.parse(await readFile(join(tmp, "index.json"), "utf8"));
  const made = [];
  for (const file of (await readdir(tmp)).filter((f) => /^columns\.(\d+\.pack|pieces\.bin)$/.test(f)).sort()) {
    await rename(join(tmp, file), join(out, file));
    made.push([file, (await stat(join(out, file))).size]);
  }
  await rm(tmp, { recursive: true });
  onProgress?.({ phase: "head columns", done: 1, total: 1 });
  return { columns, made };
}

const GAP = 32768, RUN_MAX = 4 << 20;
// Runs of [at, length] (sorted), neighbours at most GAP apart, at most RUN_MAX, within one part.
const runsOf = (list, partOf = () => 0) => {
  const runs = [];
  for (const [at, length] of [...list].sort((a, b) => a[0] - b[0])) {
    const last = runs.at(-1);
    if (last && at - last[1] <= GAP && at + length - last[0] <= RUN_MAX && partOf(at) === partOf(last[0])) last[1] = Math.max(last[1], at + length);
    else runs.push([at, at + length]);
  }
  return runs;
};
// 32 at once.
const each32 = async (list, fn) => { let k = 0; await Promise.all(Array.from({ length: 32 }, async () => { while (k < list.length) { const i = k++; await fn(list[i], i); } })); };

/** Where each of a cut's features is, by its OSM id (#1053), as the live build's files say: made
 *  by goblin-rs cutids from its tiles (tileParts: js/goblin/index.js cut's). { ids: index.json's
 *  relations, ways and nodes, made: [[file, size]] }. */
async function cutIds(out, tileParts, bin, onProgress) {
  onProgress?.({ phase: "ids", done: 0, total: 1 });
  const input = join(out, "ids.in.json"), said = join(out, "ids.json");
  await writeFile(input, JSON.stringify(tileParts.map(([zoom, box, at, parts]) => [zoom, ...cellOf(zoom, box), at, parts])));
  execFileSync(bin, ["cutids", out], { stdio: ["ignore", "ignore", "inherit"] });
  const ids = JSON.parse(await readFile(said, "utf8")), made = [];
  for (const f of [input, said]) await rm(f);
  for (const [name, { parts }] of Object.entries(ids)) for (const i of parts.keys()) made.push([`${name}.${i}.bin`, (await stat(join(out, `${name}.${i}.bin`))).size]);
  onProgress?.({ phase: "ids", done: 1, total: 1 });
  return { ids, made };
}

/** A cut's by-kind copy (#1060): { root, tags, blocks, kinds, made: [[file, size]] }. inCut(box):
 *  whether a block's box meets the region. recording: cutRegion's fetch, that keeps the
 *  ranges it reads. */
async function cutCopy(base, index, out, { fetchFn, recording, inCut, bin, onProgress, reader, bbox, boxes, done: tilesKept }) {
  const range = async (file, at, length, f = fetchFn) => {
    const r = await f(`${base}/${file}`, { headers: { Range: `bytes=${at}-${at + length - 1}` } });
    if (r.status !== 206) throw new Error(`region: ${base}/${file}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  // The list's directory, then its pieces that meet the region, then their entries that do.
  // (In parts, kinds.cut.N.bin, its directory in the first; before, one file.)
  const c = index.kinds.cut;
  const lists = c.parts ? c.parts.map((start, i) => ({ file: `kinds.cut.${i}.bin`, start })) : [{ file: c.file, start: 0 }];
  const listed = (at, length) => { const f = partAt(lists, at); return range(f.file, at - f.start, length); };
  const head = await listed(0, 8);
  const n = new DataView(head.buffer, head.byteOffset).getUint32(4, true);
  const dir = new DataView((await listed(8, 20 * n)).buffer);
  let at = 8 + 20 * n;
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const box = [0, 1, 2, 3].map((j) => dir.getFloat32(20 * i + 4 * j, true)), length = dir.getUint32(20 * i + 16, true);
    if (inCut(box)) pieces.push([at, length]);
    at += length;
  }
  const entries = [];
  await each32(runsOf(pieces, (x) => partAt(lists, x)), async ([a, e]) => {
    const bytes = await listed(a, e - a);
    for (const [p, length] of pieces) if (p >= a && p + length <= e) for (const r of JSON.parse(new TextDecoder().decode(await unpack(bytes.subarray(p - a, p - a + length))))) if (inCut(r[0])) entries.push(r);
  });
  // The root: the pack's parts, the copy's keys, and its kinds' names (in its pieces, a top ref's
  // apiece: those of the kinds kept).
  const root = decodeRoot(zlib.gunzipSync(new Uint8Array(await (await fetchFn(`${base}/${index.kinds.root}`)).arrayBuffer())));
  const ids = [...new Set(entries.map((r) => r[8][0]))].sort((a, b) => a - b);
  const want = new Set(ids);
  let p = 0;
  const tops = root.refs.map((r, i) => { const x = { at: p, length: root.lengths[i], lo: r[8][0], hi: r[8][1] }; p += x.length; return x; }).filter((t) => ids.some((k) => k >= t.lo && k <= t.hi));
  const names = new Map();
  await each32(runsOf(tops.map((t) => [t.at, t.length])), async ([a, e]) => {
    const bytes = await range(root.file, a, e - a);
    for (const t of tops) if (t.at >= a && t.at + t.length <= e) {
      const [, kinds] = JSON.parse(zlib.gunzipSync(bytes.subarray(t.at - a, t.at - a + t.length)));
      kinds.forEach((name, j) => { if (want.has(t.lo + j)) names.set(t.lo + j, name); });
    }
  });
  // The blocks, kept where the build has them (by recording: a rerun reads them from the disk).
  const files = partsOf(root.parts, "kinds");
  const runs = runsOf(entries.map((r) => [r[1], r[2]]), (x) => partAt(files, x));
  let done = 0;
  await each32(runs, async ([a, e]) => {
    const f = partAt(files, a);
    await range(f.file, a - f.start, e - a, recording);
    onProgress?.({ phase: "copy", done: ++done, total: runs.length });
  });
  // Their huge shapes (#1059): a block meets the region, but some of its rows may not, and their
  // shapes may be in no tile the cut has. Kept as the tiles' are, or their outline alone (left).
  const bigs = await reader.cutBigs(entries.map((r) => r[5] || []), { bbox, boxes, done: tilesKept });
  onProgress?.({ phase: "copy's huge shapes", done: bigs.shapes, total: bigs.shapes });
  // Its trees, as the build makes them, its kinds numbered anew (in the build's order).
  const cutId = new Map(ids.map((k, i) => [k, i]));
  const start = root.parts.at(-1) + 2 ** 34; // (past the build's last part, whatever its size)
  const input = join(out, "kinds.cut.in.json");
  await writeFile(input, JSON.stringify({ start, dictionaries: index.dictionaries, parts: root.parts, kinds: ids.map((k) => names.get(k)), keys: root.keys, covers: root.covers, entries: entries.map((r) => { const c = cutId.get(r[8][0]); return [...r.slice(0, 8), [c, c], ...r.slice(9)]; }) }));
  // (And their tag index, #1053, made there of the blocks; from the build's, only its root, 1 MB of
  // the planet's 900: what each key has outside the copy.)
  const tagRoot = join(out, "tags.root.in"), { tags: said } = index.kinds;
  if (said?.parts) await writeFile(tagRoot, await range("tags.0.bin", 0, said.root));
  execFileSync(bin, ["kindscut", out], { stdio: ["ignore", "ignore", "inherit"] });
  await rm(input);
  await rm(tagRoot, { force: true });
  const { root: rootFile, whole: { tags } } = writePieces(out);
  // (Not kinds.json: the reader reads the root and its pieces alone.)
  await rm(join(out, "kinds.json"));
  const made = [`kinds.${root.parts.length}.pack`, "kinds.pieces.bin", rootFile, ...(tags?.parts || []).map((_, i) => `tags.${i}.bin`)];
  const size = async (f) => { const h = await open(join(out, f), "r"); try { return (await h.stat()).size; } finally { await h.close(); } };
  return { root: rootFile, tags, blocks: entries.length, kinds: ids.length, left: bigs.left, shapes: bigs.shapes, shapeBytes: bigs.bytes, made: await Promise.all(made.map(async (f) => [f, await size(f)])) };
}

const boxOf = (g) => { const ps = []; const walk = (c) => (typeof c[0] === "number" ? ps.push(c) : c.forEach(walk)); walk(g.type === "GeometryCollection" ? g.geometries.map((x) => x.coordinates) : g.coordinates); return unionOf(ps.map(([x, y]) => [x, y, x, y])); };
const unionOf = (bs) => bs.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);
const overlap = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : g.type === "GeometryCollection" ? g.geometries.flatMap(polygonsOf) : []);

/** An outline's parts' boxes (a polygon's each), those that overlap made one, till none do:
 *  the islands of an arctic archipelago one box, Alaska's Aleutians either side of 180°
 *  two. */
export function partBoxes(outline) {
  let boxes = polygonsOf(outline).map((p) => unionOf(p[0].map(([x, y]) => [x, y, x, y])));
  for (let merged = true; merged;) {
    merged = false;
    const out = [];
    for (const b of boxes) {
      const i = out.findIndex((o) => overlap(o, b));
      if (i < 0) out.push(b);
      else { out[i] = unionOf([out[i], b]); merged = true; }
    }
    boxes = out;
  }
  return boxes.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Whether a box meets an outline (js/goblin/reach.js): each part tested only where its box
 *  meets the box. */
export function outlineMeets(outline, { grid = 1024 } = {}) {
  const polys = polygonsOf(outline);
  const parts = polys.map((p) => ({ box: unionOf(p[0].map(([x, y]) => [x, y, x, y])), g: { type: "Polygon", coordinates: p } }));
  const exact = (b) => parts.some((p) => overlap(p.box, b) && reaches(p.g, b));
  if (!grid) return exact;
  // A raster of the outline's box (#1060: Ontario's outline is 1.6 ms a box, and a cut asks of
  // 100,000s of the copy's blocks): each cell the boundary crosses (each edge's pieces, at most
  // a cell long, their boxes' cells: a few more, never fewer), else inside or out by its middle.
  // A box that meets a cell inside, meets the outline; one that meets only cells outside, doesn't;
  // else the exact test.
  const [w, s, e, n] = unionOf(parts.map((p) => p.box));
  if (!(e > w && n > s)) return exact;
  const cw = (e - w) / grid, ch = (n - s) / grid;
  const col = (x) => Math.max(0, Math.min(grid - 1, Math.floor((x - w) / cw))), row = (y) => Math.max(0, Math.min(grid - 1, Math.floor((y - s) / ch)));
  const edge = new Uint8Array(grid * grid), inside = new Uint8Array(grid * grid);
  for (const poly of polys) {
    // (Each polygon's own even-odd: two that overlap are inside where they do.)
    const crossings = Array.from({ length: grid }, () => []);
    for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) {
      const [x0, y0] = ring[i], [x1, y1] = ring[i + 1];
      const k = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0) / cw, Math.abs(y1 - y0) / ch)));
      for (let j = 0; j < k; j++) {
        const ax = x0 + ((x1 - x0) * j) / k, ay = y0 + ((y1 - y0) * j) / k, bx = x0 + ((x1 - x0) * (j + 1)) / k, by = y0 + ((y1 - y0) * (j + 1)) / k;
        for (let r = row(Math.min(ay, by)); r <= row(Math.max(ay, by)); r++) for (let c = col(Math.min(ax, bx)); c <= col(Math.max(ax, bx)); c++) edge[r * grid + c] = 1;
      }
      // (Where it crosses each row's middle: even-odd, holes and all.)
      const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
      for (let r = Math.max(0, Math.ceil((lo - s) / ch - 0.5)); r < grid; r++) {
        const y = s + (r + 0.5) * ch;
        if (y >= hi) break;
        if (y >= lo) crossings[r].push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    crossings.forEach((xs, r) => {
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil((xs[i] - w) / cw - 0.5)); c < grid && w + (c + 0.5) * cw < xs[i + 1]; c++) inside[r * grid + c] = 1;
    });
  }
  // (Sums over the grid, to count a box's cells of each.)
  const sums = (a) => { const t = new Int32Array((grid + 1) * (grid + 1)); for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++) t[(r + 1) * (grid + 1) + c + 1] = a[r * grid + c] + t[r * (grid + 1) + c + 1] + t[(r + 1) * (grid + 1) + c] - t[r * (grid + 1) + c]; return t; };
  const solid = sums(inside.map((v, i) => v && !edge[i])), crossed = sums(edge);
  const count = (t, c0, r0, c1, r1) => t[(r1 + 1) * (grid + 1) + c1 + 1] - t[r0 * (grid + 1) + c1 + 1] - t[(r1 + 1) * (grid + 1) + c0] + t[r0 * (grid + 1) + c0];
  return (b) => {
    if (b[2] < w || b[0] > e || b[3] < s || b[1] > n) return false;
    const c0 = col(b[0]), c1 = col(b[2]), r0 = row(b[1]), r1 = row(b[3]);
    if (count(solid, c0, r0, c1, r1) > 0) return true;
    return count(crossed, c0, r0, c1, r1) > 0 && exact(b);
  };
}

/** A place's outline, by its name (data-places' best match), Wikidata id (Q30) or OSM
 *  relation (r148838): its boundary's GeoJSON feature. */
export async function placeOutline(place, { fetch: fetchFn = globalThis.fetch } = {}) {
  let id = /^[rQ]\d+$/.test(place) ? place : null;
  if (!id) {
    const [best] = await searchPlaces(place, { fetch: fetchFn });
    if (!best) throw new Error(`region: no place "${place}"`);
    id = best.osm;
  }
  const f = await boundaryOf(id, { fetch: fetchFn });
  if (!f?.geometry || !polygonsOf(f.geometry).length) throw new Error(`region: ${place} (${id}) has no outline`);
  return f;
}

const GOBLIN_RS = fileURLToPath(new URL("../goblin-rs/target/release/goblin-rs", import.meta.url));

const GOBLIN_RS_DIR = fileURLToPath(new URL("../goblin-rs", import.meta.url));
const RELEASE = "https://github.com/chat-maps/website/releases/download/goblin-rs-bin";
// (The release's names for this machine: .github/workflows/goblin-rs-release.yml.)
const PLATFORMS = { "linux-x64": "x86_64", "linux-arm64": "aarch64", "darwin-arm64": "darwin-aarch64", "darwin-x64": "darwin-x86_64" };
const runs = (bin) => /^usage: goblin-rs/m.test(`${spawnSync(bin, [], { encoding: "utf8" }).stderr || ""}`);

/** The goblin-rs to run (GOBLIN_RS, else tools/goblin-rs/target/release/goblin-rs), as
 *  tools/goblin/fetch-goblin-rs.sh puts it there, with no Rust needed: the release's
 *  prebuilt one for this checkout's tools/goblin-rs (its git tree, as committed) and this
 *  machine (Linux or macOS, x86-64 or ARM), its SHA-256 checked and run once; else built
 *  with cargo, which does nothing if it's up to date (an old one can't read a newer cut). */
export async function findGoblinRs({ fetch: fetchFn = globalThis.fetch, base = process.env.GOBLIN_RS_BASE || RELEASE, log = (m) => console.log(m) } = {}) {
  if (process.env.GOBLIN_RS) return process.env.GOBLIN_RS;
  const git = (...a) => spawnSync("git", ["-C", GOBLIN_RS_DIR, ...a], { encoding: "utf8" });
  const tree = git("rev-parse", "HEAD:tools/goblin-rs").stdout?.trim() || null;
  const clean = tree && git("diff", "--quiet", "HEAD", "--", ".").status === 0;
  const platform = PLATFORMS[`${process.platform}-${process.arch}`];
  const marker = `${GOBLIN_RS}.tree`;
  let why = !tree ? "not a git checkout" : !clean ? "tools/goblin-rs has local changes" : !platform ? `none for ${process.platform} ${process.arch}` : !zlib.zstdDecompressSync ? `Node ${process.version} can't unpack it (22.15 or later can)` : null;
  if (!why) {
    if ((await readFile(marker, "utf8").catch(() => "")).trim() === tree && existsSync(GOBLIN_RS)) return GOBLIN_RS;
    const name = `goblin-rs-${tree}-${platform}.zst`;
    try {
      const get = retrying(fetchFn);
      const [packed, sum] = await Promise.all([`${base}/${name}`, `${base}/${name}.sha256`].map(async (u) => {
        const res = await get(u);
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${u}`);
        return new Uint8Array(await res.arrayBuffer());
      }));
      const want = new TextDecoder().decode(sum).trim().split(/\s+/)[0];
      if (createHash("sha256").update(packed).digest("hex") !== want) throw new Error(`${name}: its SHA-256 isn't the release's`);
      await mkdir(dirname(GOBLIN_RS), { recursive: true });
      const tmp = `${GOBLIN_RS}.part`;
      await writeFile(tmp, zlib.zstdDecompressSync(packed));
      await chmod(tmp, 0o755);
      if (!runs(tmp)) throw new Error(`${name} doesn't run here`);
      await rename(tmp, GOBLIN_RS);
      await writeFile(marker, tree + "\n");
      log(`goblin-rs: prebuilt (${tree.slice(0, 12)}, ${platform})`);
      return GOBLIN_RS;
    } catch (e) {
      why = e.message;
    }
  }
  await rm(marker, { force: true });
  if (spawnSync("cargo", ["--version"]).status !== 0) throw new Error(`goblin-rs: no prebuilt one (${why}), and no cargo to build it: install Rust (https://rustup.rs), or cut with --no-names`);
  log(`goblin-rs: building it (no prebuilt one: ${why})`);
  // (From its folder: its .cargo/config.toml, the CPU it's built for, is read from there.)
  execFileSync("cargo", ["build", "--release", "--locked", "--quiet"], { cwd: GOBLIN_RS_DIR, stdio: ["ignore", "ignore", "inherit"] });
  return GOBLIN_RS;
}

/** A cut's own name index, in OUT/names: goblin-rs names (bin: findGoblinRs's) on its tiles
 *  in `bbox`. qrank: QRank's file (goblin-rs names QRANK), or "none". */
export function cutNames(out, bbox, { qrank = "none", bin = process.env.GOBLIN_RS || GOBLIN_RS, stdio = ["ignore", "ignore", "inherit"] } = {}) {
  // (A place's cut: its boxes, each "w,s,e,n", by ";".)
  const boxes = typeof bbox[0] === "number" ? [bbox] : bbox;
  execFileSync(bin, ["names", out, join(out, "names")], { stdio, env: { ...process.env, BBOX: boxes.map((b) => b.join(",")).join(";"), QRANK: qrank, AREAS: "", CROSSINGS: "tiles" } });
}

/** The ranks a build's name index (at `namesBase`) gave the wikidata in `bbox`, from its
 *  qrank.bin (goblin-rs names write_qrank_cells, #596): only the blocks of the box's cells
 *  are read. Written to `file` as a QRANK file for goblin-rs names ("Entity,QRank", each
 *  rank as the least QRank it is, which goblin-rs reads back as that rank): how many Qs, or
 *  null where the index has none (built without QRank, or before #596). */
export async function cutQrank(namesBase, bbox, file, { fetch: fetchFn = globalThis.fetch } = {}) {
  const r = await fetchFn(`${namesBase}/index.json`);
  if (!r.ok) throw new Error(`region: ${namesBase}/index.json: HTTP ${r.status}`);
  const q = (await r.json()).qrank;
  if (!q) return null;
  const ranks = await qrankIn(namesBase, q, bbox, { fetch: fetchFn });
  await writeFile(file, "Entity,QRank\n" + [...ranks].map(([id, rank]) => `Q${id},${10 ** (rank / 10)}\n`).join(""));
  return ranks.size;
}

/** A build's name index's name (pipeline.sh NAMES_NAME): planet-20261219's is
 *  planet-names-20261219. */
export const namesOf = (base) => base.replace(/\/([a-z]+)-([^/]+)$/, "/$1-names-$2");

/** Ranges, [start, length], sorted, with those that overlap or touch made one. */
export function merge(list) {
  const out = [];
  for (const [s, l] of [...list].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[0] + last[1]) last[1] = Math.max(last[1], s + l - last[0]);
    else out.push([s, l]);
  }
  return out;
}

/** A fetch that reads a cut (or any build) from its folder, as the reader asks:
 *  `${base}/file`, whole or by its Range header. A range a cut doesn't have (of a file it
 *  has in part, as region.json says) is an error, not the zeros of its file's holes. */
export async function folderFetch(dir, base = "region") {
  let have = null;
  try { have = JSON.parse(await readFile(join(dir, "region.json"), "utf8")).files; } catch {}
  return async (url, init) => {
    const file = String(url).slice(base.length + 1).split("?")[0];
    const m = rangeOf(init);
    if (!m) {
      try { return new Response(await readFile(join(dir, file))); } catch { return new Response("not found", { status: 404 }); }
    }
    const start = Number(m[1]), length = Number(m[2]) - start + 1;
    if (have?.[file] && !have[file].some(([s, l]) => s <= start && start + length <= s + l)) return new Response(`not in the region: ${file} ${start}+${length}`, { status: 416 });
    const h = await open(join(dir, file)).catch(() => null);
    if (!h) return new Response("not found", { status: 404 });
    try {
      const bytes = new Uint8Array(length);
      await h.read(bytes, 0, length, start);
      return new Response(bytes, { status: 206 });
    } finally { await h.close(); }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const noNames = args.includes("--no-names"), noCopy = args.includes("--no-copy");
  const at = args.indexOf("--place");
  const placeName = at >= 0 ? args[at + 1] : null;
  const plain = args.filter((a, i) => a !== "--no-names" && a !== "--no-copy" && (at < 0 || (i !== at && i !== at + 1)));
  // (BUILD left out: the live one, js/shared/live.js.)
  const [build, ...more] = plain.length === (placeName ? 1 : 2) ? [LIVE_GOBLIN, ...plain] : plain;
  const out = placeName ? more[0] : more[1];
  let bbox = placeName ? null : more[0]?.split(",").map(Number);
  if (!build || !out || (placeName ? more.length !== 1 : more.length !== 2 || bbox?.length !== 4 || bbox.some((n) => !Number.isFinite(n)))) {
    console.error("usage: node tools/goblin/region.mjs [BUILD] (w,s,e,n | --place NAME|Q30|r148838) OUT [--no-names] [--no-copy]   (BUILD: the live one if left out; QRANK=file: QRank's, for the name index, if not the build's; NAMES=url: a name index for its ranks, if not the live one, js/shared/live.js)");
    process.exit(2);
  }
  const base = /^https?:/.test(build) ? build.replace(/\/$/, "") : `${BUILDS}/${build}`;
  const t = Date.now();
  let outline = null, place = null;
  if (placeName) {
    const f = await placeOutline(placeName);
    outline = f.geometry;
    place = { osm: f.properties.osm, name: f.properties.name };
    console.log(`${placeName}: ${place.name} (${place.osm})`);
  }
  const bin = noNames && noCopy ? null : await findGoblinRs();
  const r = await cutRegion(base, bbox, out, { outline, place, goblinRs: bin, byKind: !noCopy, onProgress: ({ phase, done, total }) => process.stderr.write(`\r${phase}: ${done}/${total}   `) });
  process.stderr.write("\n");
  bbox = r.bbox;
  let qrank = process.env.QRANK || "none";
  if (!noNames && !process.env.QRANK) {
    // (The build's own ranks, from its name index: #596.)
    const names = process.env.NAMES || `${BUILDS}/${LIVE_NAMES}`, file = join(out, "qrank.csv");
    const n = await cutQrank(names, bbox, file);
    if (n != null) qrank = file;
    console.log(n == null ? `${names}: no qrank.bin, so no QRank (QRANK=file for one)` : `QRank: ${n} wikidata ranks from ${names}`);
  }
  if (!noNames) cutNames(out, r.boxes || bbox, { qrank, bin });
  console.log(`${out}: ${r.tiles} tiles, ${r.outlines} outlines, ${(r.bytes / 1e6).toFixed(1)} MB in ${r.files} files${r.copy ? `, the by-kind copy's ${r.copy.blocks} blocks of ${r.copy.kinds} kinds` : ""}${r.columnBytes ? `, ${(r.columnBytes / 1e6).toFixed(1)} MB of head columns` : ""}${noNames ? "" : ", and a name index"}, ${((Date.now() - t) / 1e3).toFixed(0)} s`);
}
