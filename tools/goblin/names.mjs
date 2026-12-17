// A name index for a themed goblin sidecar (tools/goblin/themed.mjs's packs), for pins
// (js/goblin/names.js reads it, #334): what's called something, or numbered something,
// and where, without reading any tile.
//   node tools/goblin/names.mjs SIDECAR_DIR OUTDIR
// (Or tools/goblin-rs's: goblin-rs names SIDECAR_DIR OUTDIR, the same files to the byte, ~5x as
// fast: CI's goblin-rs job checks they're the same. A change here is a change there.)
// Four tables, each a file (or parts of one) of sorted keys in zstd blocks of about 8 KB (raw),
// compressed with the table's own dictionary (trained on its blocks: needs the zstd command), and
// pages listing the blocks, and above as many pages, lists of them (OUTDIR/index.json has the top list):
//   names  each name from each of its words on ("egg fountain", "fountain"): a prefix
//          of any word of a name finds it. Japanese and Chinese, written without spaces,
//          split into words by Intl.Segmenter (only here: a query is a prefix).
//          A route (a relation's, "show the ixpress"), as a line: never a pin (#406).
//          A line's pieces of one name (a street's ways), side by side: one row. A later
//          word on so many names no search reads them all (NAMED_BLOCKS: "road",
//          "park"): not a key of this table (the local table's, still).
//   top    the best 8 places (js/core/pins.js placeScore) per map cell (z8, z10, z12) and first
//          3 letters of a word: suggestions while the first word is short.
//   local  the names of places pins suggest, by z10 cell first: all of a town's.
//   addr   each house number with its street ("35 dekay street").
//   cross  with CROSSINGS (goblin-rs crossings' file, #350), where two streets meet: both
//          names, in order ("king street north|university avenue east"), once.
// Built area by area (AREAS: tools/goblin/areas.mjs's, #346; else one, the world): every
// key starts with its area's id ("0a~": js/goblin/names.js areaKey), a row in the area its
// point is in, an area's rows side by side, each with its own lone words and top places.
// A table's blocks in stretches of about STRETCH_RAW characters, each in a part of its own
// and compressed with its own dictionary (at the part's start, the next parts of the
// stretch pointing back at it): an area's dictionaries are of its own names, its region's.
// A row: its key, then tab-separated fields (js/goblin/names.js FIELDS); in a block,
// a key is written as the characters it shares with the one before, then the rest, and the
// fields as encodeRow writes them (fewer bytes, read back the same).
// JOBS=n: tiles decoded by n worker threads (default: one per core).
// Memory: an area's rows, once, and one table's more (Ontario's 42M features: ~1.5 GB live). Run
// it as node --max-old-space-size=3000 tools/goblin/names.mjs …: with no cap, Node lets garbage
// pile up while there's memory free (Ontario peaked at 6 GB; capped at 2.5 GB, 4.6 GB, as fast).
// PART_MAX=bytes: a table's file is split in parts of at most this (default 4e6); a block or
// page is never split. Small, as Cloudflare's cache, missing a range, reads its file from the
// start up to it: 8 kB 85 MB in took ~2.8 s cold, near the start ~0.4 s.
// BBOX=west,south,east,north: only the tiles that touch this box (one province of a planet).
// AREAS=areas.json: the areas (tools/goblin/areas.mjs), AREAS_ONLY=3,10: of them, only
// these (by their place in the list), the others left out of the index.
// STRETCH_RAW=characters: a dictionary's stretch of blocks (default 13e6, ~4 MB written).
// CROSSINGS=crossings.tsv: goblin-rs crossings' file, for the cross table (none without it).
// PAGE=n: entries a list holds (default js/goblin/names.js PAGE; fewer, to test lists of lists).
import { readFileSync, openSync, readSync, writeFileSync, mkdirSync, closeSync, writeSync, mkdtempSync, rmSync } from "node:fs";
import { gzipSync, gunzipSync, zstdCompress, constants as zlibConstants } from "node:zlib";
import { promisify } from "node:util";
import { execFileSync, execFile } from "node:child_process";
import { join } from "node:path";
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { cpus, tmpdir } from "node:os";
import { decodeTile, PACK_CODEC } from "../../js/goblin/codec.js";
import { makeFilter, norm } from "../../js/core/filters.js";
import { placeScore, houseNumbers } from "../../js/core/pins.js";
import { nearStreets } from "../../js/core/streets.js";
import { inArea } from "../../js/core/area.js";
import { mallPhrase } from "../../js/plugins/within/index.js";
import { areaOf } from "./areas.mjs";
import { KIND_KEYS, NAME_FIELDS, ADDR_FIELDS, BLOCK, PAGE as PAGE_DEFAULT, TOP_ZOOMS, LOCAL_ZOOM, NAMED_BLOCKS, nameKeys, cellOf, plainStreet, keyStreet, cellCorner, nameFeature, areaKey } from "../../js/goblin/names.js";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { lonFromX, latFromY } from "../../js/gob/mercator.js";
const PAGE = +(process.env.PAGE || PAGE_DEFAULT);

const NAMES = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand"];
const [src, out] = isMainThread ? process.argv.slice(2) : workerData.args;
if (!src || !out) throw new Error("usage: node tools/goblin/names.mjs SIDECAR_DIR OUTDIR");
const index = readIndex(src);
const codec = PACK_CODEC[index.format];
if (!codec) throw new Error(`${src}: format ${index.format} isn't a themed pack`);
const parts = index.parts || (index.pack ? [{ file: index.pack, start: 0 }] : null);
if (!parts) throw new Error(`${src}: no packed tiles`);

// A record's point: its own, else the middle of its shape's box; and that box's size in m².
function placeOf(r) {
  const g = r.g || r.o;
  if (!g) return r.p ? [r.p, 0] : [null, 0];
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  const m2 = /Polygon/.test(g.type) ? (e - w) * 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 110540 : 0;
  return [r.p || [(w + e) / 2, (s + n) / 2], m2];
}
const TYPE = { n: "node", w: "way", r: "relation" };
const suggestable = makeFilter(["named"]);
const clean = (v) => String(v).replace(/[\t\n\r]+/g, " ").trim();

// Streets, as the basemap's (js/core/streets.js STREETS): not paths, busways or railways.
const STREET_HW = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|unclassified|living_street|service)$/;
const GRID = 0.002; // degrees: a cell of the streets' grid, more than NEAR_M (150 m) across

/** Where a place with no address is, as pin suggestions say it ("in Fairview Park mall",
 *  "near King Street & Weber Street"), from its tile's malls and streets: worked out here,
 *  so that suggesting it reads nothing more (#334). A place near its tile's edge may miss
 *  a street of the next. */
function whereFinder(recs) {
  const malls = [], grid = new Map();
  const cell = (x, y) => `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
  for (const r of recs) {
    const tags = r.tags || {}, g = r.g;
    if (!g || !tags.name) continue;
    if (tags.shop === "mall" && /Polygon/.test(g.type)) malls.push([mallPhrase(clean(tags.name)), g]);
    if (!STREET_HW.test(tags.highway || "") || !/LineString/.test(g.type)) continue;
    const f = { type: "Feature", properties: { name: clean(tags.name) }, geometry: g };
    const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
    const cells = new Set();
    for (const line of lines) for (let i = 0; i < line.length; i++) {
      const [a, b] = [line[i], line[Math.min(i + 1, line.length - 1)]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (GRID / 2)));
      for (let k = 0; k <= n; k++) cells.add(cell(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
    }
    for (const c of cells) (grid.get(c) || grid.set(c, []).get(c)).push(f);
  }
  return ([x, y]) => {
    const mall = malls.find(([, g]) => inArea([x, y], [g]));
    if (mall) return `in ${mall[0]}`;
    const near = new Set();
    const cx = Math.floor(x / GRID), cy = Math.floor(y / GRID);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const f of grid.get(`${cx + i},${cy + j}`) || []) near.add(f);
    return near.size ? nearStreets([x, y], [...near]) : "";
  };
}

// A tile's rows: [names rows, address rows, line rows], each [key, fields…] joined by tabs; a
// line row (a named line's: a street's way) has all its name's keys, joined by KEYS, and then
// its box's west, south, east, north (1e-5°).
const KEYS = "\u0001";
// (A part opened for each read: the planet's pack has thousands, past the open files allowed.)
function rowsOf(t) {
  const read = (off, n) => {
    let i = parts.length - 1;
    while (parts[i].start > off) i--;
    const b = Buffer.alloc(n), fd = openSync(`${src}/${parts[i].file}`, "r");
    try { readSync(fd, b, 0, n, off - parts[i].start); } finally { closeSync(fd); }
    return b;
  };
  const names = [], addrs = [], lines = [];
  let at = t.offset + t.head + (t.wayNames || 0);
  const recs = [];
  // (goblin-10: a tile's poi in pieces, each gzipped apart, t.pieces their sizes.)
  t.chunks.forEach((n, i) => {
    for (const m of i === 0 && t.pieces ? t.pieces : [n]) {
      const start = at;
      at += m;
      if (m) for (const r of decodeTile(gunzipSync(read(start, m)), codec)) recs.push(r);
    }
  });
  const whereOf = whereFinder(recs);
  {
    for (const r of recs) {
      const tags = r.tags || {};
      if (tags.type === "route_master") continue; // (its routes are, each)
      const [p, m2] = placeOf(r);
      if (!p) continue;
      const x = Math.round(p[0] * 1e5), y = Math.round(p[1] * 1e5);
      const values = [...new Set(NAMES.flatMap((k) => (typeof tags[k] === "string" ? tags[k].split(";").map(clean).filter(Boolean) : [])))];
      if (values.length) {
        const primary = clean(tags.name || tags.brand || values[0]);
        const kk = KIND_KEYS.find((k) => tags[k] !== undefined);
        const kind = kk ? `${kk}=${clean(tags[kk])}` : "";
        const known = tags.wikidata || tags.wikipedia || tags["brand:wikidata"] ? 1 : 0;
        let ok = false;
        try { ok = !!suggestable(tags, TYPE[r.t]); } catch {}
        const area = m2 > 1 ? Math.round(Math.log2(m2)) : 0;
        const addr = tags["addr:housenumber"] && tags["addr:street"] ? `${clean(tags["addr:housenumber"]).replace(/ /g, "")} ${clean(tags["addr:street"])}` : "";
        const where = ok && !addr ? clean(whereOf(p)) : "";
        const g = r.g || r.o, box = g && /LineString/.test(g.type) ? boxOf(g) : null;
        // (A route's piece: a place in each SPAN square it passes through, not its box's middle,
        // which can be far from a box it crosses: a route is one piece per tile, #406.)
        const at = box && r.t === "r" && tags.type === "route" ? alongOf(g) : [[x, y]];
        for (const v of values) {
          const keys = nameKeys(v);
          for (const [px, py] of at) {
            const fields = { name: primary, also: v === primary ? "" : v, kind, flags: known | (ok ? 2 : 0), area, addr, where, x: px, y: py };
            const row = NAME_FIELDS.map((f) => fields[f]).join("\t");
            // (A line's piece once, with all its keys: its rows, a key each, made once it's merged.)
            if (box) { if (keys.length) lines.push(`${keys.join(KEYS)}\t${row}\t${box.join("\t")}`); }
            else for (const key of keys) names.push(`${key}\t${row}`);
          }
        }
      }
      const street = tags["addr:street"] || tags["addr:place"];
      if (tags["addr:housenumber"] && street) {
        const fields = { number: clean(tags["addr:housenumber"]), street: clean(street), city: clean(tags["addr:city"] || ""), x, y };
        for (const num of houseNumbers(tags["addr:housenumber"])) addrs.push([`${num} ${plainStreet(street)}`, ...ADDR_FIELDS.map((f) => fields[f])].join("\t"));
      }
    }
  }
  return [names, addrs, lines];
}
// A line's places (1e-5°) along it, every SPAN/2 at most: the first in each SPAN square.
const alongOf = (g) => {
  const seen = new Map();
  for (const line of g.type === "LineString" ? [g.coordinates] : g.coordinates) for (let i = 0; i < line.length; i++) {
    const a = line[i], b = line[Math.min(i + 1, line.length - 1)];
    const ax = a[0] * 1e5, ay = a[1] * 1e5, dx = b[0] * 1e5 - ax, dy = b[1] * 1e5 - ay;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (SPAN / 2)));
    for (let k = 0; k <= n; k++) {
      const x = Math.round(ax + (dx * k) / n), y = Math.round(ay + (dy * k) / n), c = `${Math.floor(x / SPAN)},${Math.floor(y / SPAN)}`;
      if (!seen.has(c)) seen.set(c, [x, y]);
    }
  }
  return [...seen.values()];
};
const boxOf = (g) => {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  walk(g.coordinates);
  return [w, s, e, n].map((v) => Math.round(v * 1e5));
};

// Pieces of a line by their name, kind and all (not where), whose boxes are within NEAR of
// each other's, a chain of them: one street, river, railway. Each, a row per SPAN square
// its pieces' points are in (so a search in a box the line crosses still finds it): the
// piece's whose point is nearest the middle of those pieces' boxes.
const NEAR = 200, SPAN = 2000; // 1e-5°: ~200 m, ~2 km
function mergeLines(lines) {
  const groups = new Map();
  for (const r of lines) {
    const f = r.split("\t"), k = f.slice(0, 7).join("\t");
    (groups.get(k) || groups.set(k, []).get(k)).push({ row: f.slice(0, -4).join("\t"), x: +f[f.length - 6], y: +f[f.length - 5], box: f.slice(-4).map(Number) });
  }
  const out = [];
  for (const ps of groups.values()) {
    ps.sort((a, b) => a.box[0] - b.box[0]);
    const up = ps.map((_, i) => i), root = (i) => (up[i] === i ? i : (up[i] = root(up[i])));
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length && ps[j].box[0] <= ps[i].box[2] + NEAR; j++) {
      const a = ps[i].box, b = ps[j].box;
      if (b[1] <= a[3] + NEAR && a[1] <= b[3] + NEAR) up[root(j)] = root(i);
    }
    const chains = new Map();
    ps.forEach((p, i) => (chains.get(root(i)) || chains.set(root(i), []).get(root(i))).push(p));
    for (const chain of chains.values()) for (const c of Object.values(Object.groupBy(chain, (p) => `${Math.floor(p.x / SPAN)},${Math.floor(p.y / SPAN)}`))) {
      const w = Math.min(...c.map((p) => p.box[0])), s = Math.min(...c.map((p) => p.box[1])), e = Math.max(...c.map((p) => p.box[2])), n = Math.max(...c.map((p) => p.box[3]));
      const mx = (w + e) / 2, my = (s + n) / 2;
      out.push(c.reduce((a, b) => (Math.hypot(b.x - mx, b.y - my) < Math.hypot(a.x - mx, a.y - my) ? b : a)).row);
    }
  }
  return out;
}

// A stretch's dictionary: trained (zstd --train) on up to SAMPLES of its blocks, spread
// through it, of DICT bytes at most; none for a stretch of fewer than SAMPLES_MIN blocks.
// Blocks at LEVEL: as fast to write as gzip's best, and 3-5% bigger than zstd's best
// (19), which is six times slower. Trained with fastcover's k=50, d=8, not by trying 5 sets
// (what --train does, which nearly always picks those): a third of the build's time saved,
// and as small (in Canada and Japan).
const TRAIN = "--train-fastcover=k=50,d=8";
const DICT = 32768, SAMPLES = 2000, SAMPLES_MIN = 64, LEVEL = 9;
const run = promisify(execFile);
async function trainDict(samples) {
  if (samples.length < SAMPLES_MIN) return null;
  const dir = mkdtempSync(join(tmpdir(), "names-dict-"));
  try {
    const files = samples.map((text, i) => { const p = join(dir, `${i}`); writeFileSync(p, text); return p; });
    await run("zstd", [TRAIN, "-q", `--maxdict=${DICT}`, "-o", join(dir, "dict"), ...files]);
    return readFileSync(join(dir, "dict"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!isMainThread) {
  // A tile's rows, those whose point is in `box` (an area's: all, with none).
  parentPort.on("message", ([k, box]) => {
    const [names, addrs, lines] = rowsOf(index.tiles[k]);
    if (!box) return parentPort.postMessage([names, addrs, lines]);
    const inBox = (at) => (r) => { const f = r.split("\t"); return areaOf([{ box }], [+f[at] / 1e5, +f[at + 1] / 1e5]) === 0; };
    parentPort.postMessage([names.filter(inBox(8)), addrs.filter(inBox(4)), lines.filter(inBox(8))]);
  });
} else {
  try { execFileSync("zstd", ["--version"], { stdio: "ignore" }); } catch {
    throw new Error("names: needs the zstd command, to train each stretch's dictionary (apt install zstd)");
  }
  const JOBS = Number(process.env.JOBS) || cpus().length;
  // (Blocks compress on libuv's threads, as many as JOBS: set before it starts them.)
  process.env.UV_THREADPOOL_SIZE ||= String(JOBS);
  const box = process.env.BBOX ? process.env.BBOX.split(",").map(Number) : null;
  if (box && (box.length !== 4 || box.some((v) => !Number.isFinite(v)))) throw new Error(`BBOX=${process.env.BBOX}: want west,south,east,north`);
  // The areas, each with its id; a row is in the one its point is in. With no AREAS, one:
  // the world (every row of the tiles read, wherever it is).
  const multi = !!process.env.AREAS;
  let areas = multi ? JSON.parse(readFileSync(process.env.AREAS, "utf8")) : [{ box: [-180, -90, 180, 90] }];
  if (!Array.isArray(areas) || !areas.length || areas.length > 36 * 36 || areas.some((a) => a?.box?.length !== 4 || a.box.some((v) => !Number.isFinite(v)))) throw new Error(`AREAS=${process.env.AREAS}: want a list of at most ${36 * 36} areas, each { box: [w, s, e, n] }`);
  areas = areas.map((a, i) => ({ id: areaKey(i).slice(0, -1), box: a.box }));
  if (process.env.AREAS_ONLY) {
    const only = process.env.AREAS_ONLY.split(",").map(Number);
    if (!multi || only.some((i) => !Number.isInteger(i) || !areas[i])) throw new Error(`AREAS_ONLY=${process.env.AREAS_ONLY}: want places in the list of AREAS`);
    areas = areas.filter((_, i) => only.includes(i));
  }
  // The cross table's rows (CROSSINGS: goblin-rs crossings' file, a line a point where
  // streets of two names or more meet), those in BBOX: a row a pair of the names there,
  // keyed by both (plainStreet), in order, then both as written, then the point (1e-5°).
  let crossings = null;
  if (process.env.CROSSINGS) {
    crossings = [];
    const fd = openSync(process.env.CROSSINGS, "r"), buf = Buffer.alloc(1 << 24);
    let rest = Buffer.alloc(0), n;
    const line = (l) => {
      if (!l) return;
      const f = l.split("\t");
      const x = Math.round(lonFromX(+f[0]) * 1e5), y = Math.round(latFromY(+f[1]) * 1e5);
      if (box && !(x / 1e5 >= box[0] && x / 1e5 <= box[2] && y / 1e5 >= box[1] && y / 1e5 <= box[3])) return;
      const at = new Map(); // key -> the name as written (the first of those of that key)
      for (const v of f.slice(2)) { const k = plainStreet(v); if (k && !k.includes("|") && !at.has(k)) at.set(k, clean(v)); }
      const keys = [...at.keys()].sort();
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) crossings.push(`${keys[i]}|${keys[j]}\t${at.get(keys[i])}\t${at.get(keys[j])}\t${x}\t${y}`);
    };
    // (In pieces: the planet's is past the longest string Node makes.)
    // (Bytes kept to the last line's end: a character may be cut between two reads.)
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      const got = Buffer.concat([rest, buf.subarray(0, n)]), i = got.lastIndexOf(10);
      if (i < 0) { rest = got; continue; }
      got.toString("utf8", 0, i).split("\n").forEach(line);
      rest = Buffer.from(got.subarray(i + 1));
    }
    line(rest.toString("utf8"));
    closeSync(fd);
  }
  const touches = (b, c) => b[0] <= c[2] && b[2] >= c[0] && b[1] <= c[3] && b[3] >= c[1];
  for (const a of areas) a.tiles = index.tiles.map((t, k) => k).filter((k) => touches(index.tiles[k].bbox, a.box) && (!box || touches(index.tiles[k].bbox, box)));
  if (!areas.some((a) => a.tiles.length)) throw new Error(`${src}: no tiles in ${box ? `BBOX=${process.env.BBOX}` : "the areas"}`);

  // Tiles decoded by up to JOBS workers, a task each: [tile, box] (the worker above); the
  // workers stopped when done, so that their memory is free while the rows are written.
  const each = (tasks, got) => {
    let next = 0;
    return Promise.all(Array.from({ length: Math.min(JOBS, tasks.length) }, () => new Promise((resolve, reject) => {
      const w = new Worker(new URL(import.meta.url), { workerData: { args: [src, out] } });
      const go = () => (next < tasks.length ? w.postMessage(tasks[next++]) : w.terminate().then(resolve));
      w.on("message", (r) => { got(r); go(); });
      w.on("error", reject);
      w.on("exit", (code) => code !== 0 && code !== 1 && reject(new Error(`worker exited ${code}`)));
      go();
    })));
  };

  // The kinds (amenity=cafe) of the most names, commonest first: a row has its number in
  // this list (base 36), not the kind (index.json's kinds; at most 36² of them). One list for
  // every area: of a sample of the tiles (every KIND_EVERY'th, all of them, whichever areas
  // are built), each kind there at all; with no AREAS, of every name, those of KIND_MIN.
  const KIND_MIN = 20, KIND_EVERY = 20;
  let kinds = null, kindCode = new Map();
  const countKinds = (count, rows) => { for (const r of rows) { const k = r.split("\t", 4)[3]; if (k) count.set(k, (count.get(k) || 0) + 1); } };
  const setKinds = (count, min) => {
    kinds = [...count].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 36 * 36).map(([k]) => k);
    kindCode = new Map(kinds.map((k, i) => [k, i.toString(36)]));
  };
  if (multi) {
    const count = new Map();
    await each(index.tiles.map((t, k) => k).filter((k) => k % KIND_EVERY === 0).map((k) => [k, null]), ([n, , l]) => { countKinds(count, n); countKinds(count, l); });
    setKinds(count, 1);
  }

  // The same name and kind within ~300 m, from tiles side by side (a street in two): once.
  // (Of sorted rows, where those alike but for their place are side by side: kept as they
  // come, not each row copied into one big set.)
  const dedupe = (rows) => {
    const out = [];
    let head = null, seen = null;
    for (const r of rows) {
      const y = r.lastIndexOf("\t"), x = r.lastIndexOf("\t", y - 1);
      const h = r.slice(0, x), k = `${Math.round(+r.slice(x + 1, y) / 300)},${Math.round(+r.slice(y + 1) / 300)}`;
      if (h !== head) (head = h), (seen = new Set());
      if (!seen.has(k)) seen.add(k), out.push(r);
    }
    return out;
  };
  // An area's tables, each written (`write(table, rows)`, sorted) as soon as it's worked out
  // and let go, so that the area's rows are in memory once and one table's more at a time.
  // Its names rows, how many.
  async function areaRows(area, write) {
    const names = [], addrs = [], lines = [];
    await each(area.tiles.map((k) => [k, multi ? area.box : null]), ([n, a, l]) => { for (const r of n) names.push(r); for (const r of a) addrs.push(r); for (const r of l) lines.push(r); });
    // Where streets meet (the same pair within ~300 m: once).
    if (crossings) await write("cross", dedupe(crossings.filter((r) => { const f = r.split("\t"); return !multi || areaOf([{ box: area.box }], [+f[3] / 1e5, +f[4] / 1e5]) === 0; }).sort()));
    // Addresses first, and let go: the rest is of names.
    await write("addr", dedupe(addrs.sort()));
    addrs.length = 0;
    // (Rows as strings sort by their keys: a key has no tab, and a tab sorts before what's in keys.)
    // (Sorted first: which piece stands for a line is not up to which worker was first.)
    for (const r of mergeLines(lines.sort())) { const t = r.indexOf("\t"), rest = r.slice(t); for (const k of r.slice(0, t).split(KEYS)) names.push(k + rest); }
    lines.length = 0;
    const allRows = dedupe(names.sort()); // (sorted first, so which of two alike rows stays is not up to which worker was first)
    names.length = 0;
    if (!kinds) { const count = new Map(); countKinds(count, allRows); setKinds(count, KIND_MIN); }
    // A later word of so many names that a search would read more than NAMED_BLOCKS blocks
    // of them ("road", "park"): no search reads them, so they aren't written. (A name that's
    // just the word, or starts with it, still is.)
    const later = (r) => { const f = r.split("\t"); return f[0] !== nameKeys(f[2] || f[1])[0]; };
    const lone = new Map();
    for (const r of allRows) { const k = r.slice(0, r.indexOf("\t")); if (!k.includes(" ")) lone.set(k, (lone.get(k) || 0) + r.length + 1); }
    const unread = new Set([...lone].filter(([, n]) => n > NAMED_BLOCKS * BLOCK).map(([k]) => k));
    // local: the places pins suggest, each name from each word on as in names, by map cell
    // first: every one of an area's, for a town's or a city's suggestions.
    let localRows = [];
    for (const r of allRows) {
      const f = r.split("\t");
      if (!(+f[4] & 2)) continue;
      localRows.push(`${LOCAL_ZOOM}/${cellOf([+f[f.length - 2] / 1e5, +f[f.length - 1] / 1e5], LOCAL_ZOOM)}|${r}`);
    }
    await write("local", localRows.sort());
    localRows = null;
    // top: per map cell (at zooms TOP_ZOOMS: for a province, a city, a town) and first 3
    // letters of a word, the 8 likeliest places (those a pin suggests), at most 3 of a name.
    const groups = new Map();
    for (const r of allRows) {
      const f = r.split("\t"), row = Object.fromEntries(NAME_FIELDS.map((k, i) => [k, f[i + 1]]));
      if (!(+row.flags & 2)) continue;
      const pre = [...f[0]].slice(0, 3).join(""); // (each key starts at a word: every word's first three letters)
      if ([...pre].length < 3 || pre.includes(" ")) continue;
      const score = placeScore(nameFeature(row));
      for (const z of TOP_ZOOMS) {
        const g = `${z}/${cellOf([+row.x / 1e5, +row.y / 1e5], z)}|${pre}`;
        let list = groups.get(g);
        if (!list) groups.set(g, (list = []));
        list.push([score, row.also || row.name, r]); // (the row itself: written with its cell's key only if it's kept)
      }
    }
    const topRows = [];
    for (const [g, list] of groups) {
      const seen = new Map();
      let n = 0;
      for (const [, name, r] of list.sort((a, b) => b[0] - a[0] || a[1].length - b[1].length || (a[1] < b[1] ? -1 : 1))) {
        if ((seen.get(name) || 0) === 3) continue;
        seen.set(name, (seen.get(name) || 0) + 1);
        topRows.push(`${g}${r.slice(r.indexOf("\t"))}`);
        if (++n === 8) break;
      }
    }
    groups.clear();
    await write("top", topRows.sort());
    topRows.length = 0;
    const nameRows = allRows.filter((r) => !unread.has(r.slice(0, r.indexOf("\t"))) || !later(r));
    if (unread.size) console.log(`names ${area.id}: ${allRows.length - nameRows.length} rows of later words left out: ${[...unread].slice(0, 30).join(", ")}`);
    allRows.length = 0;
    await write("names", nameRows);
    const n = nameRows.length;
    nameRows.length = 0;
    return n;
  }

  mkdirSync(out, { recursive: true });
  const PART_MAX = +(process.env.PART_MAX || 4e6);
  const STRETCH_RAW = +(process.env.STRETCH_RAW || 13e6);
  if (!(PART_MAX > 0) || !(STRETCH_RAW > 0)) throw new Error("PART_MAX, STRETCH_RAW: want numbers of bytes");
  // A row as written: its kind as its code; a local or top row's place from its cell's corner
  // (fewer digits); an address's number and street, unless its key says them (js/goblin/names.js rowsOf).
  const encodeRow = (table, r) => {
    const f = r.split("\t");
    if (table === "cross") {
      const [a, b] = f[0].split("|");
      if (f[1] === keyStreet(a)) f[1] = "";
      if (f[2] === keyStreet(b)) f[2] = "";
      return f.join("\t");
    }
    if (table === "addr") {
      const sp = f[0].indexOf(" ");
      if (f[1] === f[0].slice(0, sp)) f[1] = "";
      if (f[2] === keyStreet(f[0].slice(sp + 1))) f[2] = "";
      return f.join("\t");
    }
    if (f[3]) f[3] = kindCode.get(f[3]) ?? f[3];
    if (table === "local" || table === "top") {
      const [cx, cy] = cellCorner(f[0].slice(0, f[0].indexOf("|")));
      f[8] = +f[8] - cx; f[9] = +f[9] - cy;
    }
    return f.join("\t");
  };
  // A table's blocks of an area's rows: [first key, text] each, every key starting with `pre`.
  function* blocksOf(name, rows, pre) {
    let lines = [], raw = 0, prev = "", first = null;
    for (const r of rows) {
      const tab = r.indexOf("\t"), key = pre + r.slice(0, tab);
      if (first === null) first = key;
      let n = 0;
      while (n < prev.length && n < key.length && prev[n] === key[n]) n++;
      const line = `${n}\t${(pre + encodeRow(name, r)).slice(n)}`;
      lines.push(line); raw += line.length + 1; prev = key;
      if (raw >= BLOCK) { yield [first, lines.join("\n")]; lines = []; raw = 0; prev = ""; first = null; }
    }
    if (lines.length) yield [first, lines.join("\n")];
  }
  const compress = promisify(zstdCompress);
  // A table: its areas' blocks in stretches, then pages of [first key, offset, length] per
  // block, and while there are more than PAGE pages, lists of them the same way; the index
  // has the top list, and how many levels of lists are below it. Offsets run on across the
  // parts: a part holds from its start to the next one's; its dict, the [offset, length]
  // of its blocks' dictionary.
  function table(name) {
    const parts = [], blocks = [];
    let fd = null, at = 0, dictAt = null, rows = 0, dicts = 0;
    const newPart = () => {
      if (fd !== null) closeSync(fd);
      parts.push({ file: parts.length ? `${name}.${parts.length}.bin` : `${name}.bin`, start: at, ...(dictAt ? { dict: dictAt } : {}) });
      fd = openSync(`${out}/${parts.at(-1).file}`, "w");
    };
    // (A part ends before what would take it past PART_MAX: a block or page is never split.)
    const put = (buf) => {
      if (fd === null || (at > parts.at(-1).start && at + buf.length - parts.at(-1).start > PART_MAX)) newPart();
      writeSync(fd, buf); const o = at; at += buf.length; return [o, buf.length];
    };
    // A stretch's dictionary (trained alongside others': see add).
    const train = (list) => { const step = Math.ceil(list.length / SAMPLES); return trainDict(list.filter((_, i) => i % step === 0).map(([, text]) => text)); };
    // A stretch of blocks: a part of its own, its dictionary first.
    const stretch = async (list, dict) => {
      dictAt = null;
      newPart();
      if (dict) { dictAt = parts.at(-1).dict = put(gzipSync(dict, { level: 9 })); dicts++; }
      const zstd = { ...(dict ? { dictionary: dict } : {}), params: { [zlibConstants.ZSTD_c_compressionLevel]: LEVEL } };
      // Blocks compressed a batch at a time, side by side (libuv's threads), written in order.
      // (Its size given, so that the frame says it, as a whole one compressed at once would.)
      for (let i = 0; i < list.length; i += 256) {
        const batch = list.slice(i, i + 256);
        const done = await Promise.all(batch.map(([, text]) => { const b = Buffer.from(text); return compress(b, { ...zstd, pledgedSrcSize: b.length }); }));
        done.forEach((buf, j) => blocks.push([batch[j][0], ...put(buf)]));
      }
    };
    return {
      // An area's rows, in stretches of blocks as alike in number as can be.
      async add(pre, list) {
        rows += list.length;
        let count = 0, raw = 0;
        for (const [, text] of blocksOf(name, list, pre)) count++, (raw += text.length);
        if (!count) return;
        const per = Math.ceil(count / Math.max(1, Math.round(raw / STRETCH_RAW)));
        // (JOBS stretches at a time, their dictionaries trained side by side, then written in order.)
        let run = [], ready = [];
        const flush = async () => {
          const dicts = await Promise.all(ready.map(train));
          for (let i = 0; i < ready.length; i++) await stretch(ready[i], dicts[i]);
          ready = [];
        };
        for (const b of blocksOf(name, list, pre)) if (run.push(b) === per) { ready.push(run); run = []; if (ready.length === JOBS) await flush(); }
        if (run.length) ready.push(run);
        await flush();
      },
      finish() {
        let list = blocks, levels = 0;
        do {
          const up = [];
          for (let i = 0; i < list.length; i += PAGE) up.push([list[i][0], ...put(gzipSync(JSON.stringify(list.slice(i, i + PAGE)), { level: 9 }))]);
          list = up; levels++;
        } while (list.length > PAGE);
        if (fd !== null) closeSync(fd);
        console.log(`${name}: ${rows} rows, ${blocks.length} blocks, ${(at / 1e6).toFixed(1)} MB, ${dicts} dictionar${dicts === 1 ? "y" : "ies"}`);
        return { parts, rows, levels, pages: list };
      },
    };
  }
  const tables = { names: table("names"), local: table("local"), top: table("top"), addr: table("addr"), ...(crossings ? { cross: table("cross") } : {}) };
  const built = [];
  for (const area of areas) {
    if (!area.tiles.length) { console.log(`area ${area.id}: no tiles`); continue; }
    const n = await areaRows(area, (t, rows) => tables[t].add(`${area.id}~`, rows));
    built.push({ id: area.id, box: area.box });
    console.log(`area ${area.id}: ${area.tiles.length} tiles, ${n} names rows`);
  }
  const done = Object.fromEntries(Object.entries(tables).map(([t, w]) => [t, w.finish()]));
  writeFileSync(`${out}/index.json`, JSON.stringify({ format: "names-5", source: index.source || null, sidecar: index.format, kinds, areas: built, tables: done }));
}
