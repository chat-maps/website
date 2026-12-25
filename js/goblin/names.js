// A sidecar's name index (goblin-rs names, #334): sorted keys in zstd
// blocks, read by byte range, so a name or an address is found by reading a block or
// two, not the tiles. Every key starts with its area's ("0a~": a part of the planet,
// tools/goblin/areas.mjs, #346), and a block is a zstd frame of its own (an older
// build's: with its part's dictionary). What the build and the reader share, and the reader.
import { norm } from "../shared/filters.js";
import { zstdDecoder } from "./zstd.js";
import { unpack } from "./unpack.js";
import { CELL } from "./codec.js";
import { lonFromX, latFromY } from "../gob/mercator.js";

// The decoder's wasm, beside this file: found from js/map/core/ too, where the page's bundle is
// (tools/build.mjs BUNDLE_DIR).
const ZSTD_WASM = new URL("../goblin/zstddec.wasm", import.meta.url);

// What a row holds after its key, in order.
// flags: 1 known to Wikidata, 2 a place pins suggest; area: log2 of its m², in areaSteps (names-8: eighths of its real m², #857; before, whole, of its box's; 0: a point or a line);
// addr: its house number and street ("1 Austin Terrace"; "Marzahner Chaussee 189" where its
// country puts the street first, #713; or its addr:place for want of a street), which tells
// places of a name apart.
export const NAME_FIELDS = ["name", "also", "kind", "flags", "area", "addr", "where", "x", "y"];
export const ADDR_FIELDS = ["number", "street", "city", "x", "y"];
// A cross row's (where two streets meet, keyed "a|b", in order): both as written, its point.
export const CROSS_FIELDS = ["a", "b", "x", "y"];
// goblin-rs's tables (tools/goblin-rs/src/names.rs): a town's (its id, base 36, as wide
// as every other's; its region and country, #561: "" none, undefined in builds before), and
// a street's numbers in a cell ("35,120,-40 37,…": each with its
// place from the cell's corner). With a towns table, every other table's row has its
// town's id last ("": none).
export const TOWN_FIELDS = ["name", "place", "x", "y", "region", "country"];
// A names table's row's last two fields, where index.json's names ids says (#564): which of
// NAME_TAGS its name is from (its place in the list), and its thing ("w" and its OSM id in
// base 36: osmOf). Only the names table's: pins' tables haven't them.
export const ID_FIELDS = ["tag", "osm"];
export const NAME_TAGS = ["name", "alt_name", "loc_name", "short_name", "official_name", "old_name", "brand"];
/** A names row's osm field as pois writes an id ("w1a2b" to "w2034991"); null for none. */
export const osmOf = (v) => (v ? `${v[0]}${parseInt(v.slice(1), 36)}` : null);
export const STREET_FIELDS = ["street", "town", "numbers"];
// An index's address rows with ids (#777: index.json's addrids): each with the ids of the
// things it is ("w1a2b;n3c4") after its city; addrst's numbers each "35,120,-40,w1a2b".
export const ADDR_OSM_FIELDS = ["number", "street", "city", "osm", "x", "y"];
// And with each a thing's, with its kind (#906: addrkinds, the kinds' list, its numbers base
// 36 as a name's are; a rarer kind as it is): its id and kind after its city.
export const ADDR_KIND_FIELDS = ["number", "street", "city", "osm", "kind", "x", "y"];
const fieldsOfTable = (table, towns, ids, addrIds, addrKinds) => {
  if (table === "towns") return TOWN_FIELDS;
  if (table === "addrst") return STREET_FIELDS;
  const f = table === "addr" || table === "addrall" || table === "addrcell" ? (addrKinds ? ADDR_KIND_FIELDS : addrIds ? ADDR_OSM_FIELDS : ADDR_FIELDS) : table === "cross" ? CROSS_FIELDS : NAME_FIELDS;
  const withTown = towns ? [...f, "town"] : f;
  return ids && table === "names" ? [...withTown, ...ID_FIELDS] : withTown;
};
export const PAGE = 1024; // blocks a page lists (and pages a list of pages, above PAGE / 8 pages)
// Blocks a search for a name reads at most: a word on more names than that (a name's
// later word: "road", "park") isn't a key of the names table (goblin-rs names).
export const NAMED_BLOCKS = 256;
// The zooms of the top table's cells: a province's, a city's, a town's (z12 ~ 10 km).
export const TOP_ZOOMS = [8, 10, 12];
// The zoom of the local table's cells (z10: about 40 by 30 km in Ontario), and how many
// of them an area may cover to be looked up in it.
export const LOCAL_ZOOM = 10, LOCAL_MAX = 9;
// The most areas a search reads, those nearest the map's middle: a town or a city is in
// one, rarely two; a country's view, in several (its suggestions are of the cells near
// the middle anyway: cellsOf).
export const AREA_MAX = 4;
// The most a name index keeps of blocks' rows as columns (searchColumns), in bytes: the
// most recently used.
export const COLUMNS_MAX = 256 * 1048576;
// Reads of a file asked for together this near are made as one, the bytes between read
// too (16 kB: with data-geocoder's bench/typing.mjs, 10% fewer requests for 2% more bytes).
export const GAP = 16384;
// Blocks search keeps decoded, as rows (8 kB of them each, before compression: a few MB).
const PARSED = 512;
/** An area's id (its place in the list of areas, base 36) as its keys start: "0a~". */
export const areaKey = (i) => `${i.toString(36).padStart(2, "0")}~`;
const CJK = /[぀-ヿ㐀-鿿豈-﫿가-힯]/;
let segmenter = null;

/** A name's keys: from each of its words on ("egg fountain", "fountain"); text
 *  written without spaces from each word Intl.Segmenter finds in it. */
export function nameKeys(v) {
  const t = norm(v).trim();
  if (!t) return [];
  const out = new Set();
  if (CJK.test(t) && typeof Intl?.Segmenter === "function") {
    segmenter ||= new Intl.Segmenter("ja", { granularity: "word" });
    for (const g of segmenter.segment(t)) if (g.isWordLike) out.add(t.slice(g.index).trim());
  } else {
    const ws = t.split(" ");
    ws.forEach((_, i) => out.add(ws.slice(i).join(" ")));
  }
  return [...out];
}

/** A street as an address key has it ("Dekay St." → "dekay st"). */
export const plainStreet = (s) => norm(s).trim();
/** A street as most are written, from its key ("dekay street" → "Dekay Street"): an addr
 *  row leaves out a street that's this. */
export const keyStreet = (k) => k.replace(/(^|\s)(\S)/gu, (m, a, b) => a + b.toUpperCase());

// A row's point as the index has it: names-7's, its cell of the map data's grid (codec.js
// toCell, #805: as the tiles have it); before, whole 1e-5°. As read (blockRows), whole
// 1e-7° (E7), either way: the SQL page's tables' unit, shape_bin's.
export const E7 = 1e7;
/** An index's x and y as E7s: [of x, of y]. */
export const toE7 = (cells) => (cells ? [(x) => Math.round(lonFromX(x * CELL) * E7), (y) => Math.round(latFromY(y * CELL) * E7)] : [(x) => x * 100, (y) => y * 100]);
const E7_OF = [toE7(false), toE7(true)];
/** The corner of a map cell ("z/x/y", its west and south), in the index's units (cells,
 *  or 1e-5°): the local and top tables' rows hold their places from their cell's corner. */
export function cellCorner(cell, cells = false) {
  const [z, x, y] = cell.split("/").map(Number), n = 2 ** z;
  if (cells) { const side = 2 ** (26 - z); return [x * side - 2 ** 25, 2 ** 25 - (y + 1) * side]; }
  return [Math.round((x / n) * 360e5 - 180e5), Math.round((Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180e5) / Math.PI)];
}

/** The z8 map cell (~110 km in Ontario) of a point, as the top table keys it: "70/93". */
export function cellOf([lng, lat], zoom = 8) {
  const n = 2 ** zoom, r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)));
  return `${x}/${y}`;
}

/** The cells ("z/x/y") at `zoom` a box ([w, s, e, n]) covers, those nearest `near` first. */
export function boxCells([w, s, e, n], near, zoom) {
  const cells = new Map();
  const steps = 16;
  for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
    const p = [w + ((e - w) * i) / steps, s + ((n - s) * j) / steps];
    const c = `${zoom}/${cellOf(p, zoom)}`;
    const d = Math.hypot(p[0] - near[0], p[1] - near[1]);
    if (!cells.has(c) || cells.get(c) > d) cells.set(c, d);
  }
  return [...cells].sort((a, b) => a[1] - b[1]).map(([c]) => c);
}

// goblin-rs's tiers table (in place of the top table): for each map cell at TIER_ZOOMS and
// the start of a name's key (tierLetters of it), the likeliest 8 places; keyed by the cell two
// zooms up, the start, and the cell ("4/1/2|wien |6/4/9"), so a cell's siblings' rows for a
// start are side by side. Every area's as one: no area's start to its keys.
export const TIER_ZOOMS = [2, 4, 6, 8, 10, 12];
export const tierLetters = (z) => (z <= 4 ? 5 : z <= 6 ? 4 : 3);
// The most blocks a tiers search reads (a few rows of 16 cells for a start: a block or two).
const TIER_BLOCKS = 8;
/** The tiers table's keys for map cells ("z/x/y") and what's typed (normalized): each cell's
 *  parent two zooms up, then as much of what's typed as starts a group at its zoom. */
export function tierKeys(cells, q) {
  const keys = new Set();
  for (const c of cells) {
    const [z, x, y] = c.split("/").map(Number);
    keys.add(`${z - 2}/${x >> 2}/${y >> 2}|${[...q].slice(0, tierLetters(z)).join("")}`);
  }
  return [...keys];
}
/** The likeliest places of map cells (cellsOf's) whose keys start as `q` (normalized) does,
 *  as far as their groups say (the caller tells the rest by their names): the tiers table's,
 *  else the top table's (an area's, `area`). With `kin` (and a tiers table), those of the
 *  cells' siblings too: round them, about four times as far. */
export async function likeliest(ix, cells, q, { area, kin = false } = {}) {
  if (!ix.index.tables.tiers) return (await Promise.all(cells.map((c) => ix.search("top", `${c}|${[...q].slice(0, 3).join("")}`, { area })))).flatMap((r) => r.rows);
  const rows = (await Promise.all(tierKeys(cells, q).map((k) => ix.search("tiers", k, { area: "", maxBlocks: TIER_BLOCKS, partial: true })))).flatMap((r) => r.rows);
  const want = new Set(cells);
  return kin ? rows : rows.filter((r) => want.has(r.key.slice(r.key.lastIndexOf("|") + 1)));
}

/** The top table's cells for a box ([w, s, e, n]): at the finest of TOP_ZOOMS where at
 *  most `max` cover it, all of them ("z/x/y", those nearest `near` first); else the
 *  `max` nearest at the coarsest. */
export function cellsOf(box, near, max = 9) {
  for (const z of [...TOP_ZOOMS].reverse()) {
    const cells = boxCells(box, near, z);
    if (cells.length <= max) return cells;
  }
  return boxCells(box, near, TOP_ZOOMS[0]).slice(0, max);
}

/** A block's text as rows (keys whole, the area's start and all): with `want` (some of
 *  `fields`), only those and the key; a row's other fields aren't split out or worked
 *  out. (As openNames' search reads them, and a decoding worker: js/goblin/namesdecode.js.) */
export function blockRows(text, fields, table, pre, want, kinds, cells = false) {
  const [ex, ey] = E7_OF[+cells];
  const has = (k) => !want || want.includes(k), osm = has("osm");
  // (addrst, its numbers wanted: a row an address, as addrcell's, #574.)
  const spread = table === "addrst" && !!want?.includes("number"), numbersAt = fields.indexOf("numbers") + 1, spreadOut = [];
  const at = fields.map((k, i) => [k, i + 1]).filter(([k]) => has(k));
  const corner = (has("x") || has("y")) && (table === "addrcell" || table === "local" || table === "top" || table === "tiers");
  const number = has("number"), street = has("street"), kind = has("kind");
  const lines = text.split("\n"), out = new Array(lines.length);
  let prev = "";
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const t1 = line.indexOf("\t");
    const shared = +line.slice(0, t1);
    let key, f = null;
    if (at.length || spread) { f = line.slice(t1 + 1).split("\t"); key = prev.slice(0, shared) + f[0]; }
    else { const t2 = line.indexOf("\t", t1 + 1); key = prev.slice(0, shared) + line.slice(t1 + 1, t2 < 0 ? undefined : t2); }
    prev = key;
    const r = { key };
    for (const [k, i] of at) r[k] = f[i];
    out[n] = r;
    if (table === "cross") {
      if (has("a") || has("b")) {
        const [a, b] = key.slice(pre.length).split("|");
        if (has("a")) r.a ||= keyStreet(a);
        if (has("b")) r.b ||= keyStreet(b);
      }
      if (has("x") && r.x) r.x = String(ex(+r.x));
      if (has("y") && r.y) r.y = String(ey(+r.y));
      continue;
    }
    if (table === "addrst") {
      const bar = key.indexOf("|");
      if (street) r.street ||= keyStreet(key.slice(bar + 1));
      if (spread && f[numbersAt]) {
        const [cx, cy] = cellCorner(key.slice(pre.length, bar), cells);
        for (const e of f[numbersAt].split(" ")) {
          const [num, dx, dy, ids] = e.split(",");
          const one = { ...r, number: num, x: String(ex(+dx + cx)), y: String(ey(+dy + cy)) };
          if (osm) one.osm = ids || "";
          spreadOut.push(one);
        }
      }
      continue;
    }
    if (table === "addrcell" || table === "addr" || table === "addrall") {
      const bar = table === "addrcell" ? key.indexOf("|") : pre.length - 1, sp = key.indexOf(" ", bar);
      if (number) r.number ||= key.slice(bar + 1, sp);
      if (street) r.street ||= keyStreet(key.slice(sp + 1));
      // (Its kind, #906: a number in index.json's addrkinds, as a name's in its kinds.)
      if (kind && r.kind && !r.kind.includes("=")) r.kind = kinds[parseInt(r.kind, 36)];
    } else if (kind && r.kind && !r.kind.includes("=")) r.kind = kinds[parseInt(r.kind, 36)];
    let cx = 0, cy = 0;
    if (corner) [cx, cy] = cellCorner(table === "tiers" ? key.slice(key.lastIndexOf("|") + 1) : key.slice(pre.length, key.indexOf("|")), cells);
    if (has("x") && r.x != null && r.x !== "") r.x = String(ex(+r.x + cx));
    if (has("y") && r.y != null && r.y !== "") r.y = String(ey(+r.y + cy));
  }
  return spread ? spreadOut : out;
}

/** Rows as columns, only `fields`: x and y Int32Arrays, the rest { bytes, starts }, their
 *  values' UTF-8 joined by U+0001, value i from starts[i] to starts[i + 1] - 1. */
export function toColumns(rows, fields) {
  return Object.fromEntries(fields.map((f) => {
    if (f === "x" || f === "y") { const a = new Int32Array(rows.length); for (let i = 0; i < rows.length; i++) a[i] = +rows[i][f] || 0; return [f, a]; }
    const bytes = new TextEncoder().encode(rows.map((r) => r[f] ?? "").join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    return [f, { bytes, starts }];
  }));
}

// A names-6 list ([offset, [first key, length], …]) as [first key, offset, length] each.
export const entriesOf = (list) => {
  let at = list[0];
  return list.slice(1).map(([k, n]) => [k, (at += n) - n, n]);
};
/** How many steps a power of two a names row's area is in (names-8: eighths, #857). */
export const areaSteps = (index) => (index.format === "names-8" || index.format === "names-9" ? 8 : 1);
// The blocks a search's maxBlocks counts: names-8's, of about BLOCK_UNIT characters. An index
// says its own (names-9's index.json `block`: 32000), and a search reads as many characters'
// worth of its blocks: so the limits the callers give (LOCAL_BLOCKS, TIER_BLOCKS, NAMED_BLOCKS)
// reach as far in either. (But two at least, if asked for two: a key that starts a block may
// end the one before, as the towns' ids do, js/sql/reader.js.)
export const BLOCK_UNIT = 8000;
export const blocksFor = (index, maxBlocks) => (maxBlocks === Infinity ? Infinity : Math.max(Math.min(maxBlocks, 2), Math.ceil((maxBlocks * BLOCK_UNIT) / (index.block || BLOCK_UNIT))));

/** A names-6 index's tables as names-5's: each part's file and start, and its top list's
 *  entries [first key, offset, length] (once: the index, changed, given back). */
export function namesTables(index) {
  if (!["names-6", "names-7", "names-8", "names-9"].includes(index.format)) return index;
  for (const [name, t] of Object.entries(index.tables)) {
    if (t.parts) continue;
    let start = 0;
    t.parts = t.starts.map((d, i) => ({ file: i ? `${name}.${i}.bin` : `${name}.bin`, start: (start += d) }));
    t.pages = entriesOf(t.pages);
  }
  return index;
}

/**
 * The index at `base` (a folder with index.json): search(table, prefix, { area }) reads
 * the rows of an area (an id from areasFor) whose key starts with `prefix`, at most
 * `maxBlocks` blocks of them (`more`: there were more). `traffic` adds up what was read:
 * { bytes, requests }. `decode`: where searchColumns decodes a block, if not here: a
 * function of a job ({ bytes, dict, fields, table, pre, want, kinds, edge, whole }) to
 * its { n, cols }, as js/goblin/namesdecode.js's pool. (names-4, as built before areas: one area, the world.)
 */
export async function openNames(base, { fetch: fetchFn = globalThis.fetch, decode = null } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`names: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  if (!["names-4", "names-5", "names-6", "names-7", "names-8", "names-9"].includes(index.format)) throw new Error(`names: ${base}: unknown format ${index.format}`);
  // (names-6: a table's parts as their starts, each from the one before, and its lists as
  // their first's offset then [first key, length] each: read as names-5's.)
  const six = ["names-6", "names-7", "names-8", "names-9"].includes(index.format);
  // (names-9: as names-8's, its blocks bigger, about 32 KB (index.json `block`): blocksFor.)
  // (names-8: a row's area, log2 of its real m², in eighths (AREA_STEPS); before, of its box's,
  // whole. A row search gives has it as log2, either way: nameFeature's.)
  const steps = areaSteps(index);
  namesTables(index);
  const areas = index.areas || [{ id: "", box: [-180, -90, 180, 90] }];
  const preOf = (id) => (id ? `${id}~` : "");
  const fieldsOf = (table) => fieldsOfTable(table, !!index.tables.towns, !!index.tables.names?.ids, !!index.addrids, !!index.addrkinds);
  const traffic = { bytes: 0, requests: 0 };
  const cache = new Map();
  // (zstd, or an older build's gzip: unpack.js, #845.)
  const gunzipBytes = unpack;
  const gunzip = async (bytes) => new TextDecoder().decode(await unpack(bytes));
  // `length` bytes at `offset` of a table, from the part that holds them. Reads asked for
  // together (in one turn of the event loop: each cell's, each area's) are made together:
  // those of a file less than GAP bytes apart in one request.
  const queued = new Map(); // file -> [{ at, length, resolve, reject }]
  const flush = () => {
    const files = [...queued];
    queued.clear();
    for (const [file, reads] of files) {
      reads.sort((a, b) => a.at - b.at);
      const runs = [];
      for (const r of reads) {
        const run = runs.at(-1);
        if (run && r.at <= run.end + GAP) run.reads.push(r), (run.end = Math.max(run.end, r.at + r.length));
        else runs.push({ start: r.at, end: r.at + r.length, reads: [r] });
      }
      for (const run of runs) {
        (async () => {
          const r = await fetchFn(`${base}/${file}?r=${run.start}-${run.end - run.start}`, { headers: { Range: `bytes=${run.start}-${run.end - 1}` } });
          if (r.status !== 206) throw new Error(`names: ${file}: HTTP ${r.status}`);
          const bytes = new Uint8Array(await r.arrayBuffer());
          traffic.bytes += bytes.length; traffic.requests++;
          // (Each a copy: decompressing a view can detach its buffer.)
          for (const x of run.reads) x.resolve(bytes.slice(x.at - run.start, x.at - run.start + x.length));
        })().catch((err) => { for (const x of run.reads) x.reject(err); });
      }
    }
  };
  // The part a table's offset is in: the last starting at or before it (by halves: a plan
  // asks it of each of tens of thousands of blocks, and a table can have hundreds of parts).
  const partIndex = (t, offset) => {
    const ps = t.parts;
    let lo = 0, hi = ps.length - 1, at = 0;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (ps[m].start <= offset) { at = m; lo = m + 1; } else hi = m - 1; }
    return at;
  };
  const partAt = (t, offset) => t.parts[partIndex(t, offset)];
  const read = (t, offset, length) => {
    const part = partAt(t, offset);
    const file = part.file, at = offset - part.start;
    const key = `${file}|${at}|${length}`;
    if (!cache.has(key)) {
      const p = new Promise((resolve, reject) => {
        if (!queued.size) setTimeout(flush, 0);
        if (!queued.has(file)) queued.set(file, []);
        queued.get(file).push({ at, length, resolve, reject });
      });
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return cache.get(key);
  };
  // The entries of a sorted list ([first key, offset, length]) that can hold keys starting
  // with p: from the last that starts before p (those starting with p itself may follow
  // one that ends with p's rows), to the last starting before p's last possible key.
  const span = (list, p) => {
    const last = (test) => { let lo = 0, hi = list.length - 1, at = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (test(list[m][0])) { at = m; lo = m + 1; } else hi = m - 1; } return at; };
    return list.slice(last((k) => k < p), last((k) => k < `${p}￿`) + 1);
  };
  const pages = new Map();
  const pageOf = (t, [, offset, length]) => {
    const key = `${t.parts[0].file}|${offset}`;
    if (!pages.has(key)) {
      const p = read(t, offset, length).then(async (b) => { const list = JSON.parse(await gunzip(b)); return six ? entriesOf(list) : list; });
      p.catch(() => pages.delete(key)); // (read again when next asked: a failed read isn't kept)
      pages.set(key, p);
    }
    return pages.get(key);
  };
  // Blocks side by side in the file read at once (one request for a run, not one each).
  const readRuns = (t, blocks) => {
    const partOf = (o) => partIndex(t, o);
    const runs = [];
    for (const b of blocks) {
      const run = runs.at(-1);
      if (run && run.end === b[1] && partOf(b[1]) === run.part) run.blocks.push(b), (run.end = b[1] + b[2]);
      else runs.push({ part: partOf(b[1]), start: b[1], end: b[1] + b[2], blocks: [b] });
    }
    for (const run of runs) {
      const keyOf = (b) => `${t.parts[run.part].file}|${b[1] - t.parts[run.part].start}|${b[2]}`;
      if (run.blocks.length < 2 || run.blocks.every((b) => cache.has(keyOf(b)))) continue;
      const all = read(t, run.start, run.end - run.start);
      for (const b of run.blocks) {
        const key = keyOf(b);
        if (cache.has(key)) continue;
        const one = all.then((bytes) => bytes.slice(b[1] - run.start, b[1] - run.start + b[2])); // (a copy: decompressing a view can detach its buffer)
        one.catch(() => cache.delete(key));
        cache.set(key, one);
      }
    }
  };
  // zstd, once; each table's dictionary (at the start of its file, gzipped), once.
  let zstd = null;
  const decoder = () => (zstd ||= fetchFn(ZSTD_WASM).then((r) => {
    if (!r.ok) throw new Error(`names: ${ZSTD_WASM}: HTTP ${r.status}`);
    return r.arrayBuffer();
  }).then(zstdDecoder).catch((err) => { zstd = null; throw err; }));
  // A block's dictionary, by its offset: its part's in an older build (names-4: its table's), once; none now.
  const dicts = new Map(), dictBytes = new Map();
  // (Its bytes, unzipped, and their key: for a decoding worker, `decode`. null: none.)
  const dictBytesOf = (t, offset) => {
    const dict = t.dict || (t.parts[0].start <= offset ? partAt(t, offset).dict : undefined);
    if (!dict) return Promise.resolve(null);
    const key = `${t.parts[0].file}|${dict[0]}`;
    if (!dictBytes.has(key)) {
      const p = read(t, dict[0], dict[1]).then(gunzipBytes).then((bytes) => ({ key, bytes }));
      p.catch(() => dictBytes.delete(key));
      dictBytes.set(key, p);
    }
    return dictBytes.get(key);
  };
  const dictOf = (t, offset) => {
    if (decode) return dictBytesOf(t, offset); // (read ahead: decoded in a worker)
    const dict = t.dict || (t.parts[0].start <= offset ? partAt(t, offset).dict : undefined);
    if (!dict) return Promise.resolve(0);
    const key = `${t.parts[0].file}|${dict[0]}`;
    if (!dicts.has(key)) {
      const p = Promise.all([decoder(), dictBytesOf(t, offset)]).then(([z, { bytes }]) => z.dictionary(bytes));
      p.catch(() => dicts.delete(key));
      dicts.set(key, p);
    }
    return dicts.get(key);
  };
  const unzstd = async (t, block) => { const [z, d, bytes] = await Promise.all([decoder(), dictOf(t, block[1]), read(t, block[1], block[2])]); return new TextDecoder().decode(z.decode(bytes, d)); };
  // A block's rows, as written (goblin-rs names): a common kind as its
  // number in index.kinds (base 36), a local or top row's place from its cell's corner,
  // an address's number and street left out when its key says them.
  const kinds = index.kinds || [];
  // (The address tables' kinds, a list of their own: #906.)
  const addrKinds = Array.isArray(index.addrkinds) ? index.addrkinds : [];
  const kindsOf = (table) => (table.startsWith("addr") ? addrKinds : kinds);
  // (names-7 says it: `cells`, #805. One without, whole 1e-5°.)
  const cells = !!index.cells;
  const rowsOf = async (t, block, fields, table, pre, want) => blockRows(await unzstd(t, block), fields, table, pre, want, kindsOf(table), cells);
  // A block's rows, kept once read, for search: typing on reads the same blocks again, and
  // decoding them again was most of a keystroke's time. (At most PARSED blocks: then afresh.)
  const parsedRows = new Map();
  const parsed = (t, block, fields, table, pre, want) => {
    const key = `${table}|${block[1]}|${pre}|${want ?? ""}`;
    if (!parsedRows.has(key)) {
      if (parsedRows.size >= PARSED) parsedRows.clear();
      const p = rowsOf(t, block, fields, table, pre, want);
      p.catch(() => parsedRows.delete(key));
      parsedRows.set(key, p);
    }
    return parsedRows.get(key);
  };
  // The blocks that can hold keys starting with `prefix`: down the lists of a table (its
  // pages, and above as many pages, lists of them: index.json has the top one), at most
  // `maxLists` lists at a level (more: null).
  const blocksOf = async (t, prefix, maxLists = Infinity) => {
    let list = t.pages;
    for (let level = 0; level < (t.levels || 1); level++) {
      const pick = span(list, prefix);
      if (pick.length > maxLists) return null;
      list = (await Promise.all(pick.map((e) => pageOf(t, e)))).flat();
    }
    const blocks = span(list, prefix);
    for (const b of blocks) dictOf(t, b[1]).catch(() => {}); // (their dictionaries, read ahead too)
    return blocks;
  };
  // An area's id, given or the only one.
  const areaOf = (area) => {
    if (area !== undefined) return area;
    if (areas.length === 1) return areas[0].id;
    throw new Error("names: which area?");
  };
  /** The areas a box ([w, s, e, n]) touches, at most AREA_MAX, those nearest `near`
   *  first (every area, with no box). */
  const areasFor = (bbox, near) => {
    if (!bbox) return areas.map((a) => a.id);
    const [x, y] = near || [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
    const off = ([w, s, e, n]) => Math.hypot(Math.max(w - x, 0, x - e), Math.max(s - y, 0, y - n));
    return areas.filter(({ box: [w, s, e, n] }) => w <= bbox[2] && e >= bbox[0] && s <= bbox[3] && n >= bbox[1]).sort((a, b) => off(a.box) - off(b.box)).slice(0, AREA_MAX).map((a) => a.id);
  };
  // (With more than maxBlocks blocks to read: none of them, unless `partial`, the first maxBlocks.)
  // (`fields`: only those of a row, and its key: less to work out.)
  async function search(table, prefix, { area, maxBlocks: asked = 64, partial = false, fields: want = null } = {}) {
    const t = index.tables[table], maxBlocks = blocksFor(index, asked);
    if (!t) return { rows: [], more: false };
    const fields = fieldsOf(table);
    const pre = preOf(areaOf(area)), whole = pre + prefix;
    const blocks = await blocksOf(t, whole);
    const more = blocks.length > maxBlocks;
    if (more && !partial) return { rows: [], more };
    readRuns(t, blocks.slice(0, maxBlocks));
    const rows = (await Promise.all(blocks.slice(0, maxBlocks).map((b) => parsed(t, b, fields, table, pre, want)))).flat().filter((r) => r.key.startsWith(whole));
    // (Copies: the kept rows are the next search's too.)
    return { rows: rows.map((r) => ({ ...r, key: r.key.slice(pre.length), ...(steps !== 1 && +r.area ? { area: String(+r.area / steps) } : {}) })), more };
  }
  // Blocks' rows as columns (x and y: Int32Arrays; the rest: { bytes, starts }, their
  // values' UTF-8 joined by U+0001, value i from starts[i] to starts[i + 1] - 1), by table,
  // block and field; and each block's count of rows. Only a whole block's: a search's
  // first and last blocks may hold others' keys too, its middle ones only its own.
  const columns = new Map(), counts = new Map();
  let columnBytes = 0;
  const colKey = (table, b, f) => `${table}|${b[1]}|${f}`;
  const sizeOf = (c) => (c instanceof Int32Array ? c.byteLength : c.bytes.length + c.starts.byteLength);
  const cachedColumns = (table, b, want) => {
    if (!counts.has(`${table}|${b[1]}`)) return null;
    const cols = {};
    for (const f of want) { const k = colKey(table, b, f), c = columns.get(k); if (!c) return null; columns.delete(k); columns.set(k, c); cols[f] = c; }
    return { n: counts.get(`${table}|${b[1]}`), cols };
  };
  async function blockColumns(t, b, table, pre, want, edge, whole) {
    const hit = edge ? null : cachedColumns(table, b, want);
    if (hit) return hit;
    let n, cols;
    if (decode) {
      // (In a worker, `decode`: the block's bytes and its dictionary's, there.)
      const [bytes, dict] = await Promise.all([read(t, b[1], b[2]), dictBytesOf(t, b[1])]);
      ({ n, cols } = await decode({ bytes, dict, fields: fieldsOf(table), table, pre, want, kinds: kindsOf(table), cells, edge, whole }));
    } else {
      let rows = await rowsOf(t, b, fieldsOf(table), table, pre, want);
      if (edge) rows = rows.filter((r) => r.key.startsWith(whole));
      n = rows.length;
      cols = toColumns(rows, want);
    }
    if (!edge) {
      counts.set(`${table}|${b[1]}`, n);
      for (const f of want) {
        const k = colKey(table, b, f);
        if (columns.has(k)) continue;
        columns.set(k, cols[f]);
        columnBytes += sizeOf(cols[f]);
      }
      for (const [k, c] of columns) { if (columnBytes <= COLUMNS_MAX) break; columns.delete(k); columnBytes -= sizeOf(c); }
    }
    return { n, cols };
  }
  /** search's rows as columns, only `fields` of them (those the table has): { chunks: [{ n,
   *  cols }], a block's each, more }. Decoded blocks are kept (COLUMNS_MAX), so a search
   *  again, or another of the same keys, needn't decode them again. */
  async function searchColumns(table, prefix, { area, maxBlocks: asked = 64, partial = false, fields = [] } = {}) {
    const t = index.tables[table], maxBlocks = blocksFor(index, asked);
    if (!t) return { chunks: [], more: false };
    // (addrst: always a row an address, its number and point too: blockRows.)
    const want = table === "addrst" ? [...new Set(["number", ...fields.filter((f) => [...fieldsOf(table), "x", "y", ...(index.addrids ? ["osm"] : [])].includes(f))])] : fields.filter((f) => fieldsOf(table).includes(f));
    const pre = preOf(areaOf(area)), whole = pre + prefix;
    const blocks = await blocksOf(t, whole);
    const more = blocks.length > maxBlocks;
    if (more && !partial) return { chunks: [], more };
    const pick = blocks.slice(0, maxBlocks), edge = (i) => i === 0 || i === blocks.length - 1;
    readRuns(t, pick.filter((b, i) => edge(i) || !cachedColumns(table, b, want)));
    const chunks = await Promise.all(pick.map((b, i) => blockColumns(t, b, table, pre, want, edge(i), whole)));
    return { chunks, more };
  }
  /** What searchColumns would read for keys starting with `prefix`, its lists read but
   *  not its blocks: { blocks, bytes, fresh } (fresh: the bytes of those not read yet). */
  async function plan(table, prefix, { area } = {}) {
    const t = index.tables[table];
    if (!t) return { blocks: 0, bytes: 0, fresh: 0 };
    const blocks = await blocksOf(t, preOf(areaOf(area)) + prefix);
    const held = (b) => { const part = partAt(t, b[1]); const at = b[1] - part.start;
      // (Or kept on disk, by a fetch with `kept`: tools/sql/cache.mjs, #1049.)
      return cache.has(`${part.file}|${at}|${b[2]}`) || !!fetchFn.kept?.(`${base}/${part.file}`, { headers: { Range: `bytes=${at}-${at + b[2] - 1}` } }); };
    return { blocks: blocks.length, bytes: blocks.reduce((n, b) => n + b[2], 0), fresh: blocks.reduce((n, b) => n + (held(b) ? 0 : b[2]), 0) };
  }
  /** Reads ahead an area's pages for keys starting with `prefix`, if at most `maxPages` (a level). */
  async function warm(table, prefix, { area, maxPages = 8 } = {}) {
    const t = index.tables[table];
    if (t) await blocksOf(t, preOf(areaOf(area)) + prefix, maxPages);
  }
  return { index, cells, areasFor, search, searchColumns, plan, warm, traffic };
}

/** A names row as a feature for js/map/core/pins.js: its names, kind and address, at its
 *  point, or as a square of its size round it (so js/map/core/pins.js weighs a campus over a
 *  building, and takes a neighbourhood's outline and its point for one place). */
export function nameFeature(r) {
  const [k, v] = r.kind ? [r.kind.slice(0, r.kind.indexOf("=")), r.kind.slice(r.kind.indexOf("=") + 1)] : [];
  // (Its address whole, as the index has it: in its country's order since #713, "Marzahner
  // Chaussee 189", so not split into its number and street.)
  const address = r.addr ? { "addr:full": r.addr } : {};
  const properties = { name: r.name, ...(r.also ? { alt_name: r.also } : {}), ...(k === "route" ? { type: "route" } : {}), ...(k ? { [k]: v } : {}), ...(+r.flags & 1 ? { wikidata: "Q" } : {}), ...address };
  // (Where it is, for a place with no address: "near King Street", worked out when built.)
  const where = r.where ? { where: r.where } : {};
  const x = +r.x / E7, y = +r.y / E7;
  if (!+r.area) return { type: "Feature", properties, ...where, geometry: { type: "Point", coordinates: [x, y] } };
  const half = Math.sqrt(2 ** +r.area) / 2, dy = half / 110540, dx = half / (111320 * Math.cos((y * Math.PI) / 180));
  return { type: "Feature", properties, ...where, point: [x, y], geometry: { type: "Polygon", coordinates: [[[x - dx, y - dy], [x + dx, y - dy], [x + dx, y + dy], [x - dx, y + dy], [x - dx, y - dy]]] } };
}

/** An addr row as a feature for js/map/core/pins.js addressMatches. */
export function addressFeature(r) {
  return { type: "Feature", properties: { "addr:housenumber": r.number, "addr:street": r.street, ...(r.city ? { "addr:city": r.city } : {}) }, geometry: { type: "Point", coordinates: [+r.x / E7, +r.y / E7] } };
}
