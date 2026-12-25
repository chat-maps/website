// SPDX-License-Identifier: AGPL-3.0-only
// An experiment: read OSM features from a "goblin" sidecar (goblin-rs)
// instead of the GOB. A sidecar keeps every tagged feature's tags, IDs and its own
// shape (#608): as mapped, on a ~1 m grid (#646; simplified to ~5 m before), buildings
// squared where they fit, and below zoom 14 a big one's coarse outline too. (A sidecar
// built with the basemap's IDs, before #608, kept only a label point and a bbox for what
// the basemap's vector tiles drew: the map no longer draws those, #905.)
//
// openGoblin(base) answers like js/gob's archive: info, tilesFor(bbox), query({bbox, filter}).

import { unpack, loadDictionary } from "./unpack.js";
import { decodeTile, codeArea, tagOf, tagsFor } from "./codec.js";
import { THEMES, DESCRIPTIVE, PIECE, pieceBits, themesFor } from "./themes.js";
import { needFromColumns, BIG, decodeBlock } from "./columns.js";
import { decodeRoot } from "./kindsroot.js";
import { KINDS_IN, KINDS_BITS, kindsFor, kindKeysFor, coveredBy, spansKeys } from "./kinds.js";
import { decodeTiles, decodePiece, pieceBox, blockBox } from "./tilesbin.js";
import { headOf } from "./heads.js";
import { partsOf, partAt, partIndex } from "./parts.js";
import { relationShape, memberThemes } from "./assemble.js";
import { decodeRelationsRoot, decodeTop, relationBlock, entryIn, tileOf } from "./relations.js";
import { decodeTagsRoot, decodeTagsPage, decodeTagsList, decodeTagsTable, tagsChunk, tagsIn, hashOf } from "./tags.js";
import { tileBounds, bboxFromBox } from "../gob/mercator.js";
import { labelPoint } from "../shared/measure.js";
import { GROUPS } from "../shared/filters.js";
import { reaches, widened } from "./reach.js";

const TYPES = { n: "node", w: "way", r: "relation" };
const TILES_AT_ONCE = 32;
const COLUMN_TILES = 0;
const KIND_TILES = 0;
const ROUTES = 1 << THEMES.indexOf("routes");
// Relations that are lines made of their members (query's linked).
const LINEAL = new Set(["route", "route_master", "waterway", "superroute"]);
// The head columns' blocks, and their counts' (#523): their parts' stem, their cache keys'.
const COLUMNS = { stem: "columns", pre: "c" }, COUNTS = { stem: "counts", pre: "q" };

const intersects = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
// Whether a box meets any of `boxes`, quickly for thousands of them (a layer's
// lookups round each of its things, js/map/core/near.js): by a grid of GRID degrees, each
// box filed under the cells it covers (one over too many: checked for every box).
const GRID = 0.1, GRID_MAX = 64;
export function meetsAny(boxes) {
  if (boxes.length <= 16) return (b) => boxes.some((x) => intersects(b, x));
  const cells = new Map(), wide = [];
  const span = (b) => [Math.floor(b[0] / GRID), Math.floor(b[1] / GRID), Math.floor(b[2] / GRID), Math.floor(b[3] / GRID)];
  for (const x of boxes) {
    const [x0, y0, x1, y1] = span(x);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > GRID_MAX) { wide.push(x); continue; }
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      const k = i * 4096 + j;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(x);
    }
  }
  return (b) => {
    if (wide.some((x) => intersects(b, x))) return true;
    const [x0, y0, x1, y1] = span(b);
    // (A box over many cells, a tile's or a directory's: each box, as it'd be checked anyway.)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > cells.size) return boxes.some((x) => intersects(b, x));
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) if (cells.get(i * 4096 + j)?.some((x) => intersects(b, x))) return true;
    return false;
  };
}

const gunzip = (res) => new Response(res.body.pipeThrough(new DecompressionStream("gzip")));
// The one format read (#785): goblin-rs themed's, goblin-14: themed packs, codec.js version
// 11, themes in blocks each with its box (t.blocks, #724). Older builds don't open.
const FORMAT = "goblin-14";
// Pieces not asked for between two that are, at most this many bytes: read too, in the
// same request (and kept), rather than two requests.
const GAP = 32768; // (what a request costs, as REQUEST says)
// A request, as bytes read, to say which of two ways reads less (query's choose).
const REQUEST = 32768;
// A box's tiles' list, unread, this long (its bytes, a request's cost with them): the by-kind
// copy's cost looked at first, not the list read to compare them (copySure).
const LONG_LIST = 262144;
// The by-kind copy's directory: so many bytes of its pieces unread, and what the tiles would
// take is asked first (choose).
const LONG_DIRECTORY = 500e3;

// bust: a fresh query string on every tile read, so none comes from a cache (for measuring).
// A feature's geometry: its kept shape, else its coarse outline, else its label point.
// A tagsApart query's feature: its tags (f.tags) its record's, made when first asked for;
// featureTag(f, key) reads one without.
class Row {
  constructor(id, properties, rec) { this.type = "Feature"; this.id = id; this.properties = properties; this.geometry = null; this.rec = rec; }
  get tags() { return this.rec.tags; }
}
/** A feature's tag: a tagsApart one's, its tags made or not; else its properties'. */
export const featureTag = (f, key) => (f instanceof Row ? tagOf(f.rec, key) : (f.tags || f.properties)[key]);

// A cache entry's size, roughly, in bytes: bytes, their length; what's decoded from bytes,
// so many times theirs (decompressed), else 1 kB. As measured in Node (#842), on the planet's
// cafés, bakeries and libraries: records 5.8-6.6 times their chunk's bytes, a block of the
// head columns 18-25 times, the kinds' directories (JSON) 4.2-4.5 times; the estimate of
// all of it within 11% of the heap they took. (Chrome's objects are smaller: less there.)
const estimate = (v) => (v instanceof Uint8Array ? v.byteLength : 1024);
const RECORDS = 6, COLUMN_BYTES = 22, PARSED = 4.4;
// A tile's part's numbers (unitsOf): start, bytes, theme bit, theme, block (-1 none), its box,
// its points' box (NaN, none). And a box of them, into an array used again (the tests keep none).
const U = 13, BOX = [0, 0, 0, 0];
const boxAt = (us, at, out) => { out[0] = us[at]; out[1] = us[at + 1]; out[2] = us[at + 2]; out[3] = us[at + 3]; return out; };
// (A chunk's records a filter kept: their share of its bytes', as many as it had, so many times.)
const keptWeight = (rs, bytes) => 64 + bytes * RECORDS * (rs.of ? rs.length / rs.of : 1);

function setShape(f, g, o, p) {
  f.geometry = g || o || { type: "Point", coordinates: p };
}

// At most this many of the map data's requests at once; the rest wait their turn. (A tag
// anywhere asked for 3,491 pages of tags.bin at once, and Chrome refused 2,116 of them,
// net::ERR_INSUFFICIENT_RESOURCES; most queries make fewer than this.)
export const MAX_REQUESTS = 32;
let inFlight = 0;
const waitingTurn = [];
async function inTurn(fn) {
  if (inFlight >= MAX_REQUESTS) await new Promise((go) => waitingTurn.push(go));
  inFlight++;
  try { return await fn(); } finally { inFlight--; waitingTurn.shift()?.(); }
}

/** A list with only what `keep` takes, in place. (Not splice with the rest as arguments: a
 *  call takes only so many, about 63,000 in a Chromium worker, #1010.) */
export function keepOnly(list, keep) {
  let n = 0;
  for (const x of list) if (keep(x)) list[n++] = x;
  list.length = n;
}

// A shapes answer (js/goblin/worker.js's, js/map/core/data.js's in the page): of features
// shapesFor read, those now whole, by "type/id", taken from `coarse` (the features waiting
// on theirs), and what it read, for the map's count of map data (#980).
export function shapesAnswer(fs, coarse, stats) {
  const shapes = {};
  for (const f of fs) {
    if (f.properties["@coarse"] !== undefined) continue;
    const ref = `${f.properties["@type"]}/${f.properties["@id"]}`;
    coarse.delete(ref);
    shapes[ref] = f.geometry;
  }
  return { shapes, stats: { reads: stats?.reads || [] } };
}

// columns: a box of at least this many tiles reads the head columns (js/goblin/columns.js,
// #333), where the sidecar has them, rather than its tiles' heads (by default every box:
// on a phone, Utah's hospitals 3.0 s -> 2.6 s, cities a tie with less read); Infinity: never.
// kinds: a box of at least this many tiles reads the by-kind copy (js/goblin/kinds.js,
// #333), where the sidecar has one and the query can; Infinity: never.
// choose: and reading it is cheaper than the tiles (query's choose); false: whenever it can.
// A piece of a file in parts (STEM.N.bin, each piece in one: tags.bin's, #743; relations.bin's,
// ways.bin's and nodes.bin's), its offset `at` in them as one, `starts` each one's start:
// [its part's file, where it is in it].
function inParts(stem, starts, at) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
  return [`${stem}.${lo}.bin`, at - starts[lo]];
}

export async function openGoblin(base, { fetch: fetchFn = globalThis.fetch, cacheSize = 1024, cacheBytes = Infinity, bust = false, columns = COLUMN_TILES, kinds: kindTiles = KIND_TILES, longList = LONG_LIST, longDirectory = LONG_DIRECTORY, choose: choosing = true, tilePieces = true, lazy = false } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`goblin: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  // (Its tiles in a file of their own, tiles.bin, where it's small: #329, js/goblin/tilesbin.js;
  // or, where it has them, in pieces, each read when a box first needs it: #506, tileList.)
  const pieced = tilePieces && index.tiles?.pieces ? index.tiles.pieces : null;
  if (index.tiles && !Array.isArray(index.tiles) && !pieced) {
    const r = await fetchFn(`${base}/${index.tiles.file}`);
    if (!r.ok) throw new Error(`goblin: ${base}/${index.tiles.file}: HTTP ${r.status}`);
    index.tiles = decodeTiles(new Uint8Array(await gunzip(r).arrayBuffer()));
  }
  if (index.format !== FORMAT) throw new Error(`goblin: ${base} is ${index.format || "goblin-0"}: this reader opens ${FORMAT} only (a build since 2026-12-21d, #785)`);
  // The tiles known (all of them, but for the pieces not read yet), and each one's place
  // in the list (the head columns', below).
  const byTip = new Map(), tileAt = new Map();
  const know = (list) => { for (const t of list) { byTip.set(t.tip, t); tileAt.set(t.tip, t.at); } };
  if (!pieced) know(index.tiles.map((t, i) => Object.assign(t, { at: i })));
  const cache = new Map(); // key -> promise
  // A query's features with shapes it left for later (query's later): { r (its record),
  // huge (its huge shapes) or tiles (the query's, its members read from) }.
  const deferred = new WeakMap();
  // At most cacheSize entries, and about cacheBytes of them (#842: a planet-wide query's
  // chunks are many and small; held by count, they pushed out what the next query needed,
  // its own first chunks too). The least lately used go first. An entry's size, once made:
  // weigh(value), else a guess (estimate).
  const weights = new Map();
  let weight = 0;
  const drop = (key) => { cache.delete(key); weight -= weights.get(key) || 0; weights.delete(key); };
  const trim = () => { while (cache.size && (cache.size > cacheSize || weight > cacheBytes)) drop(cache.keys().next().value); };
  const cached = (key, make, weigh = estimate) => {
    let p = cache.get(key);
    if (p) { cache.delete(key); cache.set(key, p); return p; }
    p = make();
    cache.set(key, p);
    p.then((v) => { if (cache.get(key) !== p) return; const w = weigh(v); weights.set(key, w); weight += w; trim(); }, () => { if (cache.get(key) === p) drop(key); });
    trim();
    return p;
  };
  // A query's filter, as decodeTile's keep (a record's shape made only if kept, #344), and
  // its number, for the records it kept from a chunk, cached apart from the chunk's bytes.
  const keeps = new WeakMap();
  let filters = 0;
  const keepOf = (filter) => {
    let k = keeps.get(filter);
    // (keys: those it reads, so a record's tags needn't be made to ask it, #842.)
    if (!k) keeps.set(filter, (k = { id: ++filters, keep: Object.assign((tags, t, id) => filter(tags, TYPES[t], id), { keys: filter.keys || null }) }));
    return k;
  };
  // lazy: a query's records with their tags made only when asked for (codec.js Lazy,
  // #842), for the SQL page, which reads few of them; the map reads them all.
  const LAZY = { lazy };
  const bustQ = () => (bust ? `?b=${Math.random().toString(36).slice(2)}` : "");
  // A range of the pack: { bytes, fromCache }. Each range has its own address (?r=…,
  // which the bucket ignores), so the browser's resource timing for it says whether
  // its HTTP cache answered (files.furfle.com sends Timing-Allow-Origin).
  // A big pack comes in parts (index.parts: { file, start }, start its first byte's offset
  // in the whole), each small enough to upload and to read quickly cold (#339). A tile too
  // big for one is cut across several (#534), so a range may span two or more: a request
  // to each, side by side.
  // (As written, maybe just their starts: js/goblin/parts.js. Or, #584, in a file of their
  // own, tiles.parts.json, for the tools; and in the tiles' pieces, read with them: a
  // visit knows only its tiles' parts, `known`, each with its number.)
  const ownParts = index.parts && !Array.isArray(index.parts) ? index.parts : null;
  const partsCount = ownParts ? ownParts.count : index.parts ? index.parts.length : index.pack ? 1 : 0;
  const fromPieces = !!(ownParts && pieced?.parts);
  let parts = [];
  if (ownParts && !fromPieces) {
    const r = await fetchFn(`${base}/${ownParts.file}`);
    if (!r.ok) throw new Error(`goblin: ${base}/${ownParts.file}: HTTP ${r.status}`);
    parts = partsOf(await r.json(), "tiles");
  } else if (index.parts && !ownParts) parts = partsOf(index.parts, "tiles");
  else if (index.pack) parts = [{ file: index.pack, start: 0 }];
  parts.forEach((p, i) => { p.i = i; });
  const known = new Map(parts.map((p) => [p.i, p]));
  const learnParts = (list) => {
    let added = false;
    for (const [i, start] of list) if (!known.has(i)) { known.set(i, { file: `tiles.${i}.pack`, start, i }); added = true; }
    if (added) parts = [...known.values()].sort((a, b) => a.start - b.start);
  };
  // (A range past the parts the visit's tiles told it of, a huge shape's of somewhere else:
  // all their starts, from the parts' own file, once.)
  let allParts = null;
  const learnAll = () => (allParts ??= (async () => {
    const r = await fetchFn(`${base}/${ownParts.file}`);
    if (!r.ok) throw new Error(`goblin: ${base}/${ownParts.file}: HTTP ${r.status}`);
    learnParts(partsOf(await r.json(), "tiles").map((p, i) => [i, p.start]));
  })());
  // (The huge shapes' coarse outlines, #989: outlines.N.pack, numbered from past any pack's end.)
  const OUTLINES = 2 ** 50, outlineParts = partsOf(index.outlines || [], "outlines");
  // Whether a range would be answered from what's kept on disk (a fetch with `kept`, #1049:
  // tools/sql/cache.mjs; the page's has none): a plan doesn't count it. inPack: of the pack.
  const onDisk = (file, at, length) => !!fetchFn.kept?.(`${base}/${file}`, { headers: { Range: `bytes=${at}-${at + length - 1}` } });
  const inPack = (start, length) => {
    if (!fetchFn.kept) return false;
    if (start >= OUTLINES) { const p = partAt(outlineParts, start - OUTLINES); return onDisk(p.file, start - OUTLINES - p.start, length); }
    const p = parts[partIndex(parts, start)], next = p && known.get(p.i + 1);
    // (Its part's end not known, or past it: as if not.)
    return !!p && p.start <= start && (next ? start + length <= next.start : p.i + 1 >= partsCount) && onDisk(p.file, start - p.start, length);
  };
  const range = async (what, start, length) => {
    const end = start + length, reads = [];
    for (let at = start; at < end && start >= OUTLINES;) {
      const i = partIndex(outlineParts, at - OUTLINES), part = outlineParts[i];
      const stop = Math.min(end, i + 1 < outlineParts.length ? OUTLINES + outlineParts[i + 1].start : Infinity);
      reads.push(rangeOf(what, part.file, at - OUTLINES - part.start, stop - at));
      at = stop;
    }
    for (let at = start; at < end && start < OUTLINES;) {
      let part = parts[partIndex(parts, at)];
      // (None known before it: a visit that read no tile yet, the tag index's (#730), its
      // huge shapes in the tile pack.)
      if ((!part || part.start > at) && fromPieces) {
        await learnAll();
        part = parts[partIndex(parts, at)];
      }
      if (!part) throw new Error(`goblin: ${what}: no part known at ${at}`);
      let next = known.get(part.i + 1);
      if (!next && part.i + 1 < partsCount && fromPieces) {
        await learnAll();
        part = parts[partIndex(parts, at)];
        next = known.get(part.i + 1);
      }
      if (!next && part.i + 1 < partsCount) throw new Error(`goblin: ${what}: part ${part.i + 1}'s start isn't known`);
      const stop = Math.min(end, next ? next.start : Infinity);
      reads.push(rangeOf(what, part.file, at - part.start, stop - at));
      at = stop;
    }
    if (reads.length === 1) return reads[0];
    const got = await Promise.all(reads);
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const g of got) { bytes.set(g.bytes, at); at += g.bytes.length; }
    return { bytes, fromCache: got.every((g) => g.fromCache) };
  };
  // A range of one file: { bytes, fromCache }.
  // (In turn: at most MAX_REQUESTS at once, each till its body is read.)
  const rangeOf = async (what, file, at, length) => {
    const url = `${base}/${file}?r=${at}-${length}${bust ? `&b=${Math.random().toString(36).slice(2)}` : ""}`;
    const bytes = await inTurn(async () => {
      const r = await fetchFn(url, { headers: { Range: `bytes=${at}-${at + length - 1}` } });
      if (!r.ok) throw new Error(`goblin: ${what}: HTTP ${r.status}`);
      if (r.status !== 206) throw new Error(`goblin: ${what}: no range support (HTTP ${r.status})`);
      return new Uint8Array(await r.arrayBuffer());
    });
    // (By its address as the browser keeps it: "../" taken out, as for a sidecar's index
    // that points at another's packs.)
    let name = url;
    try { name = new URL(url).href; } catch {}
    const e = globalThis.performance?.getEntriesByName?.(name)?.at(-1);
    return { bytes, fromCache: !!e && e.transferSize === 0 && e.encodedBodySize > 0 };
  };
  // (A piece, decompressed: zstd, or an older build's gzip, unpack.js, #845.)
  const readDict = async (id) => {
    const r = await fetchFn(`${base}/dicts/${id}.zdict`);
    if (!r.ok) throw new Error(`goblin: dictionary ${id}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const gunzipBytes = (bytes) => unpack(bytes, readDict);
  // What a read's pieces' dictionary is (#931: index.json's `dictionaries`, by theme, "heads"
  // and "kinds"), loaded beside it, not after. (If it fails, unpack's own try says.)
  const readyDict = (name) => { const id = index.dictionaries?.[name]; if (id) loadDictionary(id, readDict).catch(() => {}); };
  // A tile's head (js/goblin/themes.js), then the themes `need` (bits) asks for,
  // neighbouring ones in one read.
  // Each loads what it's asked for, and adds to `reads` a [piece, bytes, downloaded?,
  // requests] for it (js/map/core/data.js adds them up for the timer).
  const loadHead = (t, reads) => {
    const key = `${t.tip}h`;
    // Read ahead (prefetch): the first query to use it is the one its reads count for.
    const early = prefetched.get(key);
    if (early && cache.has(key)) { prefetched.delete(key); reads.push(...early); return cache.get(key); }
    const read = [`${base}|${key}`, t.head, !cache.has(key)];
    reads.push(read);
    readyDict("heads");
    return cached(key, async () => {
      const { bytes, fromCache } = await range(`tile ${t.tip} head`, t.offset, t.head);
      if (fromCache) read[2] = false;
      return { head: headOf(new TextDecoder().decode(await gunzipBytes(bytes))) };
    });
  };
  // Heads read ahead of a query: key -> the reads they made, not yet counted.
  const prefetched = new Map();
  const prefetch = (bbox) => {
    tilesFor(bbox).then((box) => prefetchTiles(box), () => {});
  };
  const prefetchTiles = (box) => {
    // (A box that reads the head columns: their directory, not its heads.)
    if (index.columns && box.length >= columns) { colIndex().catch(() => {}); return; }
    for (const { tip } of box) {
      const t = byTip.get(tip), key = `${tip}h`;
      if (cache.has(key) || prefetched.has(key)) continue;
      const reads = [];
      loadHead(t, reads).catch(() => prefetched.delete(key));
      prefetched.set(key, reads);
    }
  };
  // (Packs from before #983 have each tile's way names after its head, t.wayNames bytes,
  // which nothing reads now: skipped.)
  // A tile's parts, in the order they're stored: each theme, or poi's pieces in its place
  // (goblin-10): [cache key, start, bytes, theme bit].
  // (Each U numbers in one array a tile, not an array and a key and boxes a part: a planet
  // query's tiles had 1.5 million, ~280 MB, #895. Their keys and boxes made as used.)
  const unitsOf = (t) => (t.units ||= (() => {
    const out = [];
    let at = t.offset + t.head + (t.wayNames || 0);
    const box = (q) => { if (!q) out.push(NaN, NaN, NaN, NaN); else { const b = blockBox(t.bbox, q); out.push(b[0], b[1], b[2], b[3]); } };
    const put = (n, bit, i, j, q = null, p = null) => { if (n > 0) { out.push(at, n, bit, i, j); box(q); box(p); } at += n; };
    t.chunks.forEach((n, i) => {
      if (i === 0 && t.pieces) t.pieces.forEach((m, j) => put(m, 1 << (PIECE + j), 0, j));
      // (A theme in blocks, #724: each its own unit, with its box, read if it meets the query's.)
      // (And a routes block's points' box: read if that meets it too,
      // for a query by rows' points.)
      else if (i && t.blocks?.[i]?.length) t.blocks[i].forEach(([m, ...q], j) => put(m, 1 << i, i, j, q.slice(0, 4), q.length > 4 ? q.slice(4) : null));
      else put(n, 1 << i, i, -1);
    });
    return Float64Array.from(out);
  })());
  // A tile's parts, by number: how many, and each one's cache key, start, bytes, theme bit.
  const unitCount = (us) => us.length / U;
  const unitKey = (t, us, k) => { const i = us[k * U + 3], j = us[k * U + 4], bit = us[k * U + 2]; return bit >= 1 << PIECE ? `${t.tip}:0.${j}` : j >= 0 ? `${t.tip}:${i}b${j}` : `${t.tip}:${i}`; };
  const unitAt = (us, k) => us[k * U], unitBytes = (us, k) => us[k * U + 1], unitBit = (us, k) => us[k * U + 2];
  // What reading a tile's themes takes (as loadThemes, without what's between them). inBox:
  // whether a box meets the query's (its blocks' that don't, not read: #724); null, all. Its
  // points: the same for a block's points' box, if it's a query by rows' points (query's).
  // (inBox.block: [theme, its block's place], only that one of the theme's blocks: a relation
  // by its id, relations.bin's.)
  const inUnit = (us, k, inBox) => !inBox || (inBox.block && us[k * U + 3] === inBox.block[0] ? us[k * U + 4] === inBox.block[1] : true) && ((Number.isNaN(us[k * U + 5]) || inBox(boxAt(us, k * U + 5, BOX))) && (Number.isNaN(us[k * U + 9]) || !inBox.points || inBox.points(boxAt(us, k * U + 9, BOX))));
  // (Whether a tile's part k is asked for: its theme bit in need, poi's own only by its pieces', and in the box.)
  const wantUnit = (t, us, k, need, inBox) => !!(need & unitBit(us, k)) && !(t.pieces && unitBit(us, k) === 1) && inUnit(us, k, inBox);
  const themeBytes = (t, need, inBox = null) => { const us = unitsOf(t); let n = 0; for (let k = 0; k < unitCount(us); k++) if (wantUnit(t, us, k, need, inBox) && !inPack(unitAt(us, k), unitBytes(us, k))) n += unitBytes(us, k); return n; };
  // A theme bit asked for without its pieces' (a head's): all of them.
  const widen = (t, need) => (t.pieces && need & 1 ? need | pieceBits(t.pieces) : need);
  const loadThemes = async (t, need, reads, filter, inBox = null) => {
    const us = unitsOf(t), count = unitCount(us);
    const made = new Array(count), key = (k) => (made[k] ??= unitKey(t, us, k)); // (a part's key, made when used)
    const idx = Array.from({ length: count }, (_, k) => k);
    const { id: fid, keep } = keepOf(filter);
    // (A chunk's records this filter keeps, from its bytes.)
    const keptFrom = (key, bytes) => { let n = 0; return cached(`${key}|f${fid}`, async () => { const b = await bytes; n = b.length; return decodeTile(b, keep, LAZY); }, (rs) => keptWeight(rs, n)); };
    // (A poi piece is asked for by its bit; poi's own says nothing, without one.)
    const want = idx.map((k) => wantUnit(t, us, k, need, inBox));
    const parts = idx.map((i) => (want[i] ? cache.get(key(i)) : null));
    idx.forEach((i) => want[i] && parts[i] && reads.push([`${base}|${key(i)}`, unitBytes(us, i), false]));
    // To read: those asked for and not read yet. And for a tile with a piece read
    // already (a second query that wants its poi), all the rest of its poi, as the next
    // queries will likely want more of it: in spans, over the few bytes read before.
    const isPiece = (i) => unitBit(us, i) >= 1 << PIECE;
    const fetch = idx.map((i) => want[i] && !parts[i]);
    const rest = t.pieces && fetch.some((f, i) => f && isPiece(i)) && idx.some((i) => isPiece(i) && cache.has(key(i)));
    if (rest) idx.forEach((i) => { if (isPiece(i) && !cache.has(key(i))) fetch[i] = true; });
    let bytes = 0;
    for (let a = 0; a < count; a++) {
      if (!fetch[a]) continue;
      // The run from a: those to read, and what's between them, if that's little.
      let b = a;
      for (let c = a + 1; c < count; c++) {
        if (cache.has(key(c)) && !(rest && isPiece(c))) break;
        if (!fetch[c]) continue;
        if (unitAt(us, c) - (unitAt(us, b) + unitBytes(us, b)) > GAP) break;
        b = c;
      }
      const start = unitAt(us, a), length = unitAt(us, b) + unitBytes(us, b) - start;
      const read = range(`tile ${t.tip} ${key(a)}-${key(b)}`, start, length);
      for (let i = a; i <= b; i++) if (fetch[i]) readyDict(isPiece(i) ? "poi" : THEMES[Math.log2(unitBit(us, i))]);
      const run = [];
      read.then(({ fromCache }) => { if (fromCache) for (const r of run) r[2] = false; }, () => {});
      for (let i = a; i <= b; i++) {
        const k = key(i), at = unitAt(us, i), n = unitBytes(us, i);
        if (cache.has(k)) { run.push([`${base}|${k}+`, n, true, 0]); continue; } // (in the span, read before: again)
        const from = at - start;
        const p = cached(k, async () => gunzipBytes((await read).bytes.subarray(from, from + n)));
        if (want[i]) parts[i] = p;
        run.push([`${base}|${k}`, n, true, run.length ? 0 : 1]); // (one request for the run)
      }
      reads.push(...run);
      bytes += length;
      a = b;
    }
    return { records: (await Promise.all(parts.map((p, i) => (p ? keptFrom(key(i), p) : [])))).flat(), bytes };
  };
  // A tile's huge shapes, read apart (goblin-rs themed): "w123" -> [{ kind, start, length }].
  // (Its coarse outline, "c" (#905), not one of them: the list's .c, read only if asked.)
  const bigsOf = (t, head) => {
    if (!head.bigs) {
      head.bigs = new Map();
      const end = t.offset + t.head + (t.wayNames || 0) + t.chunks.reduce((n, c) => n + c, 0);
      for (const [type, id, kind, at, length, tags, bbox] of head.big || []) {
        const key = type + id;
        if (!head.bigs.has(key)) head.bigs.set(key, []);
        // (A negative at, #930: another tile wrote it, from this tile's start.)
        // (An outline: in the outlines' files, #989; in the tile, before.)
        const b = { kind, start: kind === "c" && outlineParts.length ? OUTLINES + at : at < 0 ? t.offset + at : end + at, length, type, id, tags, bbox };
        if (kind === "c") head.bigs.get(key).c = b;
        else if (LEFT.has(key)) continue; // (a region's cut hasn't it: its outline alone)
        else head.bigs.get(key).push(b);
      }
    }
    return head.bigs;
  };
  const loadBig = (b, reads) => {
    const read = [`${base}|b${b.start}`, b.length, !cache.has(`b${b.start}`)];
    if (!reads.some((r) => r[0] === read[0])) reads.push(read); // (not twice: read early, see loadFor)
    return cached(`b${b.start}`, async () => {
      const { bytes, fromCache } = await range(`shape at ${b.start}`, b.start, b.length);
      if (fromCache) read[2] = false;
      return decodeTile(await gunzipBytes(bytes))[0].g;
    });
  };
  // Huge shapes, several at once: those not read yet, neighbours (at most GAP apart)
  // in one request (#537), each then kept as loadBig would. Read `atOnce` requests at
  // a time (Infinity: all now); it's done when they're read.
  // Resolves to a loadBig of what it read, held here till the caller's done: more of them
  // than the cache keeps (1,024) were read again, one at a time (Ontario's lakes: 41 s, not 7).
  const loadBigs = async (list, reads, atOnce = Infinity) => {
    const runs = [], held = new Map(); // start -> its shape's promise
    // (One that fails isn't: asked for again, it's tried again.)
    const hold = (b, p) => { held.set(b.start, p); p.catch(() => { if (held.get(b.start) === p) held.delete(b.start); }); return p; };
    for (const b of list) { const p = cache.get(`b${b.start}`); if (p) hold(b, p); }
    const unread = [...new Map(list.filter((b) => !cache.has(`b${b.start}`)).map((b) => [b.start, b])).values()].sort((a, b) => a.start - b.start);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      while (b + 1 < unread.length && unread[b + 1].start - (unread[b].start + unread[b].length) <= GAP) b++;
      if (a === b) { const one = unread[a]; runs.push(() => hold(one, loadBig(one, reads))); continue; }
      runs.push(bigRun(unread.slice(a, b + 1), reads, hold));
      a = b;
    }
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(atOnce, runs.length) }, async () => {
      while (k < runs.length) await runs[k++]().catch(() => {});
    }));
    return (b, reads) => held.get(b.start) || loadBig(b, reads);
  };
  // (Neighbouring huge shapes, `list`, in one request: when called.)
  const bigRun = (list, reads, hold) => () => {
    const start = list[0].start, length = list.at(-1).start + list.at(-1).length - start;
    const read = range(`shapes at ${start}`, start, length), run = [];
    read.then(({ fromCache }) => { if (fromCache) for (const r of run) r[2] = false; }, () => {});
    for (const s of list) {
      const from = s.start - start, r = [`${base}|b${s.start}`, s.length, true, run.length ? 0 : 1]; // (one request for the run)
      run.push(r);
      if (!reads.some((x) => x[0] === r[0])) reads.push(r);
      hold(s, cached(`b${s.start}`, async () => decodeTile(await gunzipBytes((await read).bytes.subarray(from, from + s.length)))[0].g));
    }
    return read;
  };
  // reads: [piece, bytes, downloaded?, requests], for js/map/core/data.js to add up.
  // The huge shapes of the features in the head that will match: read now, with the
  // themes, not once those are read and decoded. (Heads of older sidecars have no tags.)
  // (lineal: not a route's or waterway's, which query's linked may not want.)
  // (coarse: their coarse outlines, where they have one (#905), not the shapes: an area's.)
  // (Whether a huge shape's coarse outline is to say if it reaches `bbox`, #955: its box,
  // not inside the query's, may meet it where the shape doesn't. One across the
  // antimeridian, its box the world's width: the Alaska Maritime refuge's, in every query of
  // its latitudes.)
  // (No box known for it: not to say, as before.)
  // (Whether the build measured a huge shape, so its coarse outline can stand in for it: an
  // area's "@size", a line's "@length", #948. Tags as a head's, an object.)
  const measured = (tags) => tags["@size"] !== undefined || tags["@length"] !== undefined;
  const mayMiss = (c, b, bbox) => !!(COARSE && c && b && bbox && !(b[0] >= bbox[0] && b[1] >= bbox[1] && b[2] <= bbox[2] && b[3] <= bbox[3]));
  const bigsEarly = (bigs, filter, bbox, reads, lineal = true, coarse = false) => {
    const wanted = [];
    for (const parts of bigs.values()) {
      const { type, id, tags, bbox: b } = parts[0] || parts.c;
      if (!tags || (b && bbox && !intersects(b, bbox))) continue;
      if (!lineal && TYPES[type] === "relation" && LINEAL.has(tags.type)) continue;
      let keep = false;
      try { keep = filter(tags, TYPES[type], id); } catch {}
      // (Its coarse outline alone, where it may not reach the box: query reads the shape
      // once that says it does, #955. Else an outline the build measured the shape of, its
      // "@size" (an area's) or "@length" (a line's) says; else the shape, as query reads, #948.)
      if (keep) wanted.push(...(((coarse && measured(tags)) || mayMiss(parts.c, b, bbox)) && parts.c ? [parts.c] : parts));
    }
    loadBigs(wanted, reads);
  };
  const bigHeads = new Map(); // tip -> { big }, its huge shapes from the columns (as a head's)
  const bigPending = new Map(); // tip -> the read of its huge shapes, under way
  // ---------- head columns (js/goblin/columns.js, goblin-rs columns) ----------
  const allOf = (t) => [7, t.chunks.reduce((m, c, i) => (c ? m | (1 << i) : m), 0) | pieceBits(t.pieces)];
  // (Kept apart from the cache: it's every column's directory, ~0.7 MB. And the counts'
  // (#523), the same, of counts.N.pack: read only for counts.)
  const dirs = new Map();
  // (columns.json, as builds before #552 wrote it. In pieces, where index.json says them: their root alone, the pieces read as
  // asked for, piecesFor. blocks then has only the pieces' read.)
  const colIndex = (which = COLUMNS) => dirs.get(which) || dirs.set(which, (async () => {
    const pieced = index.columns.pieces?.[which.stem];
    if (pieced) {
      let at = 0;
      const root = pieced.root.map(([key, tile, first, offset, length]) => { const r = { key, tile, first, offset, at, length, rows: null }; at += length; return r; });
      return { parts: partsOf(pieced.parts, which.stem), blocks: [], root, file: pieced.file };
    }
    const file = which === COUNTS ? index.columns.counts : index.columns.index;
    const r = await fetchFn(`${base}/${file}${bustQ()}`);
    if (!r.ok) throw new Error(`goblin: ${file}: HTTP ${r.status}`);
    const { parts: written, blocks } = await r.json();
    const parts = partsOf(written, which.stem);
    // ([key, tile, length], or [tile, length] for the key before's: goblin-rs columns.)
    let key = null, offset = 0;
    return { parts, blocks: blocks.map((row) => {
      if (row.length === 3) key = row[0];
      const [tile, length] = row.slice(-2);
      const b = [key, tile, offset, length];
      offset += length;
      return b;
    }) };
  })().catch((err) => { dirs.delete(which); throw err; })).get(which);
  // The block that has a key's line for a tile, if any: the last that starts before it.
  const before = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]);
  const lastBefore = (list, at, key, tile) => {
    let lo = 0, hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (before(at(list[mid]), [key, tile]) <= 0) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const blockOf = (dir, key, at) => {
    if (!dir.root) return lastBefore(dir.blocks, (b) => b, key, at);
    const p = dir.root[lastBefore(dir.root, (r) => [r.key, r.tile], key, at)];
    return p.rows[lastBefore(p.rows, (i) => dir.blocks[i], key, at)];
  };
  // A pieced directory's pieces for these [key, tile]s, read if they aren't (neighbours, at
  // most GAP apart, in one request, added to reads): their blocks, in dir.blocks. (A piece:
  // goblin-rs columns write_pieces.)
  const piecesFor = async (dir, wanted, reads, which) => {
    if (!dir.root) return;
    const want = [...new Set(wanted.map(([key, at]) => lastBefore(dir.root, (r) => [r.key, r.tile], key, at)))].sort((a, b) => a - b);
    const unread = want.filter((i) => !dir.root[i].got);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      const p = (k) => dir.root[unread[k]];
      while (b + 1 < unread.length && p(b + 1).at - (p(b).at + p(b).length) <= GAP) b++;
      const start = p(a).at, length = p(b).at + p(b).length - start;
      const read = [`${base}|${which.pre}dir ${start}`, length, true];
      reads.push(read);
      const got = rangeOf(`${which.stem} pieces`, dir.file, start, length).then((x) => { if (x.fromCache) read[2] = false; return x.bytes; });
      for (let k = a; k <= b; k++) {
        const piece = p(k);
        piece.got = got.then(async (bytes) => {
          const raw = await gunzipBytes(bytes.subarray(piece.at - start, piece.at - start + piece.length));
          let q = 0, i = piece.first, offset = piece.offset;
          const uv = () => { let v = 0, m = 1, c; do { c = raw[q++]; v += (c & 127) * m; m *= 128; } while (c >= 128); return v; };
          const rows = [];
          while (q < raw.length) {
            const n = uv(), key = new TextDecoder().decode(raw.subarray(q, q + n));
            q += n;
            let tile = 0;
            for (let r = uv(); r > 0; r--) {
              tile += uv();
              const len = uv();
              dir.blocks[i] = [key, tile, offset, len];
              rows.push(i++);
              offset += len;
            }
          }
          piece.rows = rows;
        });
        piece.got.catch(() => { piece.got = null; });
      }
      a = b;
    }
    await Promise.all(want.map((i) => dir.root[i].got));
  };
  // Blocks, read in runs of neighbours (at most GAP apart): block -> Map key -> Map tile -> entries.
  const loadBlocks = async (wanted, reads, which = COLUMNS) => {
    const { blocks, parts: files } = await colIndex(which);
    const pre = which.pre;
    const fileOf = (i) => partAt(files, blocks[i][2]);
    const list = [...new Set(wanted)].sort((a, b) => a - b);
    const out = new Map();
    for (let a = 0; a < list.length; a++) {
      let b = a;
      const isCached = (i) => cache.has(`${pre}${list[i]}`);
      if (isCached(a)) { reads.push([`${base}|${pre}${list[a]}`, blocks[list[a]][3], false]); out.set(list[a], cache.get(`${pre}${list[a]}`)); continue; }
      const file = fileOf(list[a]);
      // (Neighbours at most GAP apart: the blocks between read too, not kept.)
      while (b + 1 < list.length && !isCached(b + 1) && fileOf(list[b + 1]) === file && blocks[list[b + 1]][2] - (blocks[list[b]][2] + blocks[list[b]][3]) <= GAP) b++;
      const start = blocks[list[a]][2], end = blocks[list[b]][2] + blocks[list[b]][3];
      const got = rangeOf(which.stem, file.file, start - file.start, end - start);
      const run = [];
      got.then(({ fromCache }) => { if (fromCache) for (const x of run) x[2] = false; }, () => {});
      const r = got.then(({ bytes }) => bytes);
      for (let i = a; i <= b; i++) {
        const [, , at, length] = blocks[list[i]];
        const read = [`${base}|${pre}${list[i]}`, length, true, i === a ? 1 : 0];
        run.push(read);
        reads.push(read);
        let size = 0;
        out.set(list[i], cached(`${pre}${list[i]}`, async () => {
          const bytes = await gunzipBytes((await r).subarray(at - start, at - start + length));
          size = bytes.length;
          const m = new Map();
          for (const [k, tile, entries] of decodeBlock(bytes)) {
            if (!m.has(k)) m.set(k, new Map());
            m.get(k).set(tile, entries);
          }
          return m;
        }, () => size * COLUMN_BYTES));
      }
      a = b;
    }
    for (const [i, p] of out) out.set(i, await p);
    return out;
  };
  // A key's entries for the tiles, read: tile -> entries ([] for none of the key).
  const loadColumn = async (key, tiles, reads, which = COLUMNS) => {
    const dir = await colIndex(which);
    const at = tiles.map((t) => tileAt.get(t.tip));
    await piecesFor(dir, at.map((i) => [key, i]), reads, which);
    const got = await loadBlocks(at.map((i) => blockOf(dir, key, i)), reads, which);
    return new Map(tiles.map((t, n) => {
      const m = got.get(blockOf(dir, key, at[n]))?.get(key);
      return [t.tip, m?.get(at[n]) || []];
    }));
  };
  // Per tile, the themes the filter needs (as themesFor), or null: its head must say.
  // (plan: the huge shapes' column not read: a plan reads none of their shapes, and it was
  // read for every tile of the box, not waited for: France's, 14 MB, #806.)
  const needsFromColumns = async (tiles, filter, reads, skip = 0, plan = false) => {
    const columns = new Map(); // key -> tile -> entries
    // The keys the filter says it reads, at once; then any others it reads, as found.
    // (A key heads never keep the values of, as name: its column says only where it's
    // found. Not read: "maybe, with any value, or without it", everywhere.)
    const maybe = (t) => { const [types, themes] = allOf(byTip.get(t.tip)); return [[true, types, themes], [null, types, themes]]; };
    const load = (keys) => Promise.all(keys.map(async (k) => columns.set(k, DESCRIPTIVE.test(k) ? new Map(tiles.map((t) => [t.tip, maybe(t)])) : await loadColumn(k, tiles, reads))));
    if (Array.isArray(filter.keys)) await load(filter.keys.filter((k) => typeof k === "string"));
    for (;;) {
      const missing = new Set();
      const needs = new Map();
      const keys = [...columns.keys()];
      for (const t of tiles) {
        const r = needFromColumns(filter, (k) => columns.get(k)?.get(t.tip), allOf(byTip.get(t.tip)), keys);
        if (r?.missing) for (const k of r.missing) missing.add(k);
        else needs.set(t.tip, r ? r.need & ~skip : null);
      }
      if (!missing.size) {
        // The huge shapes of the tiles to read, in one go (bigsFromColumns), not tile by tile.
        // (Not waited for: read beside the themes.)
        const big = plan ? [] : tiles.filter((t) => needs.get(t.tip) && byTip.get(t.tip).big && !bigHeads.has(t.tip));
        if (big.length) {
          const p = loadColumn(BIG, big, reads).then((m) => { for (const [tip, list] of m) bigHeads.set(tip, { big: list }); });
          p.catch(() => {});
          for (const t of big) bigPending.set(t.tip, p);
        }
        return needs;
      }
      await load([...missing]);
    }
  };
  // A tile's huge shapes, from the columns: as bigsOf.
  const bigsFromColumns = async (t, reads) => {
    if (!bigHeads.has(t.tip) && bigPending.has(t.tip)) await bigPending.get(t.tip).catch(() => {});
    bigPending.delete(t.tip);
    if (!bigHeads.has(t.tip)) bigHeads.set(t.tip, { big: (await loadColumn(BIG, [t], reads)).get(t.tip) });
    return bigsOf(t, bigHeads.get(t.tip));
  };
  // (plan: what it would read of the tile's themes, { need, bytes }, not read.)
  // (noHuge: true, no huge shapes read early, beside the themes; "lineal", not routes' and
  // waterways', query's linked: those it keeps are read after.)
  const loadFor = async (tip, filter, everything, reads, bbox, skip = 0, noHuge = false, fromColumns = null, plan = false, inBox = null, coarse = false) => {
    const t = byTip.get(tip);
    if (fromColumns !== null) {
      // (The columns said; the head isn't read. Its huge shapes: only if a theme is.)
      const need = fromColumns & ~skip;
      if (!need) return { records: [], need: 0, big: null, bytes: 0 };
      if (plan) return { records: [], need, bytes: themeBytes(t, need, inBox) };
      // (Its huge shapes, read beside its themes.)
      const bigs = t.big ? bigsFromColumns(t, reads).then((b) => { if (noHuge !== true) bigsEarly(b, filter, bbox, reads, !noHuge, coarse); return b; }) : null;
      const r = await loadThemes(t, need, reads, filter, inBox);
      return { records: r.records, need, big: await bigs };
    }
    const h = await loadHead(t, reads);
    let need = everything ? ~0 : themesFor(h.head, filter);
    need &= ~skip;
    if (plan) return { records: [], need, bytes: themeBytes(t, need, inBox) };
    const big = bigsOf(t, h.head);
    if (need && noHuge !== true) bigsEarly(big, filter, bbox, reads, !noHuge, coarse);
    const r = await loadThemes(t, need, reads, filter, inBox);
    return { records: r.records, need, big };
  };
  // ---------- the by-kind copy (goblin-rs kinds) ----------
  // (Its format: version 2's, a tree of refs per kind; or 3's, the same with the kinds'
  // names, each ref of kinds.json's tree the range of the kinds under it (#442). An older
  // one isn't read.)
  const COPY_VERSIONS = [2, 3];
  const hasKinds = COPY_VERSIONS.includes(index.kinds?.version);
  // (A region's cut's huge shapes it hasn't, their coarse outlines missing its box: #592.)
  const LEFT = new Set(index.region?.left || []);
  // (Its huge shapes' coarse outlines, #905: { kind: "c", metres: their error }, or none.)
  const COARSE = index.coarse?.kind === "c" && Number.isFinite(index.coarse.metres) ? index.coarse : null;
  // (Its root, where it has one and tilePieces: its top refs' summaries and kind names
  // in pieces, read as a query needs them, copyRefs; #506, tools/goblin/kindspieces.mjs.)
  let copyDir = null; // (its index, once read)
  const copyIndex = () => (copyDir ||= (async () => {
    const root = tilePieces ? index.kinds.root : null;
    const file = root || index.kinds.index;
    const r = await fetchFn(`${base}/${file}${bustQ()}`);
    if (!r.ok) throw new Error(`goblin: ${file}: HTTP ${r.status}`);
    // (keys: the ones its kinds are of, js/goblin/kinds.js KEYS.)
    // (A root in binary, kinds.root.bin: js/goblin/kindsroot.js. Not kinds.root.json, builds
    // before 2026-12-23's, #785. Without a root, its index, JSON.)
    // (covers: the themes it holds some of, by the keys it holds them for, #752: coverBits.)
    if (root && !root.endsWith(".bin")) throw new Error(`goblin: ${root}: a root in JSON, from a build before 2026-12-23; this reads kinds.root.bin only (#785)`);
    const { parts, refs, kinds = null, keys = null, covers = {}, file: piecesFile, ends, lengths } = root ? decodeRoot(new Uint8Array(await gunzip(r).arrayBuffer())) : await r.json();
    if (!root) return { files: partsOf(parts, "kinds"), refs, kinds, keys, covers };
    let at = 0;
    const pieces = lengths.map((length) => { const p = { at, length, got: null }; at += length; return p; });
    return { files: partsOf(parts, "kinds"), refs, keys, covers, piecesFile, ends, pieces };
  })().catch((err) => { copyDir = null; throw err; }));
  // The theme bits a by-kind query reads from the copy, not the tiles: its own themes'
  // (KINDS_BITS), and each theme it holds some of (covers: buildings, points, roads) for
  // each of the keys every record the filter matches has one of (kindKeysFor): a
  // seamark's bridges, buildings and beacons, all in seamark:type's kinds (#752).
  const coverBits = async (filter) => {
    const { covers, keys } = await copyIndex();
    const need = kindKeysFor(filter, keys);
    let bits = KINDS_BITS;
    // (And addresses: only records with nothing but addr:* and source tags (goblin-rs
    // themes theme_of), so none with a kind key. Not read for it: their tiles' directory
    // alone, anywhere, is 9.6 MB.)
    if (need?.size) bits |= 1 << THEMES.indexOf("addresses");
    // (Or none of the theme's records has the key, the build's kindKeys say: it's not in
    // covers, but there's nothing to read. A building with a tourism tag is a poi, so
    // France's museums needn't ask every tile's buildings.)
    const all = index.kindKeys;
    if (need?.size) for (const [i, theme] of THEMES.entries()) {
      const held = covers[theme] || [];
      if (coveredBy(filter, keys, held, (k) => held.includes(k) || (all && !Object.hasOwn(all[theme]?.keys || {}, k)))) bits |= 1 << i;
    }
    return bits;
  };
  // The pieces of a copy's directory a query reads: in `within`, of its keys (or null: any).
  const pickPieces = (dir, within, keys) => dir.refs.map((r, i) => i).filter((i) => within(dir.refs[i][0]) && (!keys || spansKeys(dir.ends[i], keys)));
  // The bytes of them not read yet.
  const unreadPieces = async (within, filter) => {
    const dir = await copyIndex();
    return dir.pieces ? pickPieces(dir, within, kindKeysFor(filter, dir.keys)).reduce((n, i) => n + (dir.pieces[i].got ? 0 : dir.pieces[i].length), 0) : 0;
  };
  // A query's top refs of a copy, and its kinds (kindsOfQuery's, in the copy's names):
  // { files, refs, want }. With a root, only the top refs in `within` whose kinds it may
  // read (kindKeysFor), their pieces read now if they aren't (neighbours, at most GAP
  // apart, in one request, added to `reads`), and their summaries filled in.
  const copyRefs = async (within, filter, reads = []) => {
    const dir = await copyIndex();
    if (!dir.pieces) return { files: dir.files, refs: dir.refs, want: kindsOfQuery(dir.kinds, filter, dir.keys) };
    const keys = kindKeysFor(filter, dir.keys);
    const pick = pickPieces(dir, within, keys);
    const unread = pick.filter((i) => !dir.pieces[i].got);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      const p = (k) => dir.pieces[unread[k]];
      while (b + 1 < unread.length && p(b + 1).at - (p(b).at + p(b).length) <= GAP) b++;
      const start = p(a).at, length = p(b).at + p(b).length - start;
      const read = [`${base}|kroot ${start}`, length, true];
      reads.push(read);
      const got = rangeOf("kinds pieces", dir.piecesFile, start, length).then((x) => { if (x.fromCache) read[2] = false; return x.bytes; });
      for (let k = a; k <= b; k++) {
        const piece = p(k);
        piece.got = got.then(async (bytes) => JSON.parse(new TextDecoder().decode(await gunzipBytes(bytes.subarray(piece.at - start, piece.at - start + piece.length)))));
        piece.got.catch(() => { piece.got = null; });
      }
      a = b;
    }
    const got = await Promise.all(pick.map((i) => dir.pieces[i].got));
    const refs = pick.map((i, k) => { const r = [...dir.refs[i]]; r[3] = got[k][0]; return r; });
    // (Each piece's kinds, from the first of its names: the copy's.)
    let want = null;
    if (keys) {
      want = new Set();
      pick.forEach((i, k) => { const lo = dir.refs[i][8][0]; for (const j of kindsFor(filter, got[k][1], dir.keys) || []) want.add(lo + j); });
      want = [...want].sort((x, y) => x - y);
    }
    return { files: dir.files, refs, want };
  };
  const kindRange = (files, what, start, length) => {
    const f = partAt(files, start);
    return rangeOf(what, f.file, start - f.start, length);
  };
  // Pieces of the kinds' pack, read in runs of neighbours (at most GAP apart, none read
  // before): [{ key, at, length }] -> key -> what decode(bytes) makes, cached.
  // (runs: if given, gets the keys each request reads, request by request.)
  const kindReads = (files, list, decode, reads, runs = null) => {
    list.sort((a, b) => a.at - b.at);
    const out = new Map();
    for (let a = 0; a < list.length; a++) {
      if (cache.has(list[a].key)) { reads.push([`${base}|${list[a].key}`, list[a].length, false]); out.set(list[a].key, cache.get(list[a].key)); runs?.push([list[a].key]); continue; }
      let b = a;
      // (Within one part: a range can't run on into the next file.)
      const part = partAt(files, list[a].at);
      while (b + 1 < list.length && !cache.has(list[b + 1].key) && list[b + 1].at - (list[b].at + list[b].length) <= GAP && partAt(files, list[b + 1].at) === part) b++;
      const start = list[a].at, length = list[b].at + list[b].length - start;
      const got = kindRange(files, "kinds", start, length);
      readyDict("kinds");
      const run = [];
      got.then(({ fromCache }) => { if (fromCache) for (const x of run) x[2] = false; }, () => {});
      runs?.push(list.slice(a, b + 1).map((x) => x.key));
      for (let i = a; i <= b; i++) {
        const { key, at, length: n } = list[i];
        const read = [`${base}|${key}`, at - (i > a ? list[i - 1].at + list[i - 1].length : at) + n, true, i === a ? 1 : 0];
        run.push(read);
        reads.push(read);
        let size = 0;
        out.set(key, cached(key, async () => { const b = await gunzipBytes((await got).bytes.subarray(at - start, at - start + n)); size = b.length; return decode(b); }, (v) => (v instanceof Uint8Array ? v.byteLength : size * PARSED)));
      }
      a = b;
    }
    return out;
  };
  // Whether what's under a ref of the copy might match: its summary, as head columns
  // ([types, themes, { key: entries }, [[keys, entries]](, rest)]: keys of the same entries
  // together; rest, where it's given, any other key's entries, else it has none of them).
  const mightHave = ([types, themes, own, groups, rest = []], filter) => {
    const keys = new Set(Array.isArray(filter.keys) ? filter.keys.filter((k) => typeof k === "string") : []);
    const entriesOf = (k) => {
      if (Object.hasOwn(own, k)) return own[k];
      for (const [ks, entries] of groups) if (ks.includes(k)) return entries;
      return rest;
    };
    for (;;) {
      const r = needFromColumns(filter, entriesOf, [types, themes], [...keys]);
      if (!r) return true;
      if (!r.missing) return r.need !== 0;
      for (const k of r.missing) keys.add(k);
    }
  };
  // A query's records from the by-kind copy, in the boxes `within` takes: [{ records, big }]
  // (as loadFor's). Its kinds' refs that might have them, down to their blocks: a level's
  // pieces read together, and what each request reads followed as soon as it's read.
  // (plan: the bytes of its blocks it would read, not read.)
  // (A ref's at is from a base, a block's or a directory piece's: its own, if it has
  // them, else its list's. Here, from 0, and its bases the ones for the refs under it.)
  // (names: a ref's kinds, [first, last] of the copy's names, where it says.)
  // (most: the most its rows' size_m2 can be, as an area code (codec.js areaCode), #856;
  // in a ref of a build before, none. A ref without base or names has null there, then.)
  // (pop: the most its rows' popularity is ("@pop"), #869; none in a build without QRANK.)
  const from = (list, [base, dirBase]) => list.map(([box, at, length, summary, level, big, b, d, names, most, pop]) => { b ??= base; d ??= dirBase; return [box, (level ? d : b) + at, length, summary, level, big, [b, d], names ?? undefined, most, pop]; });
  // Whether a ref may have the kinds a query reads (js/goblin/kinds.js kindsFor: in
  // order, or null: any): one of them in its range of names, if it has one.
  const kindsOfQuery = (kinds, filter, keys) => {
    const set = kinds ? kindsFor(filter, kinds, keys) : null;
    return set && [...set].sort((a, b) => a - b);
  };
  const named = (r, want) => {
    if (!want || !r[7]) return true;
    const [lo, hi] = r[7];
    let a = 0, b = want.length;
    while (a < b) { const m = (a + b) >> 1; if (want[m] < lo) a = m + 1; else b = m; }
    return a < want.length && want[a] <= hi;
  };
  // A copy block's huge shapes (its ref's big list): key -> [parts], and .c, its coarse outline.
  // (A coarse outline, #905: its bytes on its shape's entry, right after it; before #916, or
  // apart from it, an entry "c" of its own. Or, #989, in the outlines' files: where, from the
  // end of the one before.) (A region's cut's LEFT, its outline alone: as bigsOf.)
  const blockBigs = (list) => {
    const big = new Map();
    let next = OUTLINES;
    for (const [type, id, kind, start, length, , coarse, step] of list) {
      const key = type + id;
      if (!big.has(key)) big.set(key, []);
      const b = { kind, start, length };
      if (kind === "c") big.get(key).c = b; // (as bigsOf's)
      else if (!LEFT.has(key)) big.get(key).push(b);
      if (step !== undefined) { next += step; big.get(key).c = { kind: "c", start: next, length: coarse }; next += coarse; }
      else if (coarse !== undefined) big.get(key).c = { kind: "c", start: start + length, length: coarse };
    }
    return big;
  };
  // (given: its blocks, as refs, the tag index's (taggedBlocks), not its directories'.)
  const fromKinds = async (within, filter, reads, progress, plan = false, given = null) => {
    const { files, refs, want } = given ? { files: (await copyIndex()).files, refs: given, want: null } : await copyRefs(within, filter, reads);
    let done = 0, total = 0, planned = 0;
    const keptBlock = (at, length) => { if (!fetchFn.kept) return false; const f = partAt(files, at); return onDisk(f.file, at - f.start, length); };
    // refs -> [promise of [{ records, big }]], in their order, however their reads finish
    // (the same query, the same answer).
    const visit = (refs) => {
      refs = refs.filter((r) => given || (named(r, want) && within(r[0]) && mightHave(r[3], filter)));
      const out = [];
      const blocks = refs.filter((r) => r[4] === 0);
      // (The tag index's: with what's between those read together, as kindReads has them,
      // #1035: half as much again, a tag's blocks being far apart in the copy.)
      if (plan && given) {
        const list = [...blocks].sort((a, b) => a[1] - b[1]);
        list.forEach(([, at, length], i) => {
          const last = i && list[i - 1], gap = last ? at - (last[1] + last[2]) : Infinity;
          if (!keptBlock(at, length)) planned += length + (gap <= GAP && partAt(files, at) === partAt(files, last[1]) ? Math.max(0, gap) : 0);
        });
      } else if (plan) for (const r of blocks) if (!keptBlock(r[1], r[2])) planned += r[2];
      if (blocks.length && !plan) {
        total += blocks.length;
        progress(done, total);
        const got = kindReads(files, blocks.map(([, at, length]) => ({ key: `kb${at}`, at, length })), (bytes) => bytes, reads);
        const { id: fid, keep } = keepOf(filter);
        out.push(Promise.all(blocks.map(async ([, at, , , , list]) => {
          let n = 0;
          const records = await cached(`kb${at}|f${fid}`, async () => { const b = await got.get(`kb${at}`); n = b.length; return decodeTile(b, keep, LAZY); }, (rs) => keptWeight(rs, n));
          progress(++done, total);
          return { records, big: blockBigs(list) };
        })));
      }
      const dirs = refs.filter((r) => r[4] > 0);
      if (dirs.length) {
        const runs = [];
        const got = kindReads(files, dirs.map(([, at, length]) => ({ key: `kd${at}`, at, length })), (bytes) => JSON.parse(new TextDecoder().decode(bytes)), reads, runs);
        const baseOf = new Map(dirs.map((r) => [`kd${r[1]}`, r[6]]));
        for (const keys of runs) out.push((async () => (await Promise.all(visit((await Promise.all(keys.map(async (k) => from(await got.get(k), baseOf.get(k))))).flat()))).flat())());
      }
      return out;
    };
    const got = (await Promise.all(visit(given || from(refs, [0, 0])))).flat();
    return plan ? planned : got;
  };
  // ---------- the tag index (#730, goblin-rs tagindex.rs: js/goblin/tags.js) ----------
  // (Builds before it, and a region's cut, have none.)
  // (Version 2, #743: in parts, tags.N.bin, each piece in one.)
  const TAGS = hasKinds && index.kinds?.tags?.version === 2 && !index.region ? index.kinds.tags : null;
  // A piece's file, and where it is in it.
  const tagsAt = (at) => inParts("tags", TAGS.parts, at);
  // A piece of tags.bin, gunzipped, cached; its read in reads.
  const tagsRead = (reads, what, key, at, length) => {
    const entry = [`${base}|${what} ${at}`, length, !cache.has(key)];
    reads.push(entry);
    return cached(key, async () => {
      const [file, inFile] = tagsAt(at);
      const r = await rangeOf(what, file, inFile, length);
      if (r.fromCache) entry[2] = false;
      return gunzipBytes(r.bytes);
    });
  };
  let tagsRoot = null;
  const tagsRootOf = (reads) => (tagsRoot ||= tagsRead(reads, "tags root", "T", 0, TAGS.root).then((b) => decodeTagsRoot(b, TAGS.root)).catch((err) => { tagsRoot = null; throw err; }));
  // The by-kind copy's blocks that have a tag (value "*": any value), as fromKinds' refs,
  // and its records in them (a value with another's hash: theirs too). { refs, records }.
  // (slice: [start, end] of the tag's blocks, in the index's order: only their pages read.)
  // (value "~part", #874: a part of a list key's values, its "key~" (tagindex.rs LIST_KEYS);
  // a key with none, a build before or not a list key's: every value's, the rows tested after.)
  const tagList = async (key, value, reads) => {
    const root = await tagsRootOf(reads);
    if (String(value).startsWith("~")) { if (root.keys.has(`${key}~`)) [key, value] = [`${key}~`, value.slice(1)]; else value = "*"; }
    const k = root.keys.get(key);
    if (!k) return { root, list: [] };
    let list;
    if (value === "*") list = decodeTagsList(await tagsRead(reads, "tags", `T${k.blocks.at}`, k.blocks.at, k.blocks.length));
    else {
      const h = hashOf(value, k.bits);
      let chunk = k.chunks;
      if (k.table) {
        const table = decodeTagsTable(await tagsRead(reads, "tags", `T${k.table.at}`, k.table.at, k.table.length), k.chunks.at);
        const i = tagsChunk(table, h);
        chunk = i < 0 ? null : table[i];
      }
      list = chunk ? tagsIn(await tagsRead(reads, "tags", `T${chunk.at}`, chunk.at, chunk.length), h) : [];
    }
    return { root, list };
  };
  const pagesOf = (root, list) => [...new Set(list.map(([b]) => Math.floor(b / root.page)))];
  // A tag's pages not read yet, in runs (#757): pages end to end in tags.bin, those at most
  // GAP apart read as one, what's between them too (a park's 1,148 pages, the world's: 20
  // requests, not 1,148). Not across a part's end (version 2: a part a file).
  // [{ at, length, pages }], in tags.bin's order.
  const pageRuns = (root, pages) => {
    const runs = [];
    for (const p of pages.filter((p) => !cache.has(`T${root.pages[p].at}`)).sort((x, y) => x - y)) {
      const { at, length } = root.pages[p], last = runs.at(-1);
      if (last && at - (last.at + last.length) <= GAP && tagsAt(last.at)[0] === tagsAt(at + length - 1)[0]) { last.length = at + length - last.at; last.pages.push(p); }
      else runs.push({ at, length, pages: [p] });
    }
    return runs;
  };
  // A tag's pages, decoded: Map page -> its blocks. Each run one request; each page cached.
  const pagesRead = async (root, pages, reads) => {
    for (const run of pageRuns(root, pages)) {
      if (run.pages.length === 1) continue; // (read alone below, as tagsRead does)
      const entry = [`${base}|tags ${run.at}`, run.length, true];
      reads.push(entry);
      const [file, inFile] = tagsAt(run.at);
      const got = rangeOf("tags", file, inFile, run.length).then((r) => { if (r.fromCache) entry[2] = false; return r.bytes; });
      for (const p of run.pages) {
        const { at, length } = root.pages[p];
        cached(`T${at}`, async () => gunzipBytes((await got).subarray(at - run.at, at - run.at + length)));
      }
    }
    return new Map(await Promise.all(pages.map(async (p) => [p, decodeTagsPage(await tagsRead(reads, "tags", `T${root.pages[p].at}`, root.pages[p].at, root.pages[p].length))])));
  };
  const taggedBlocks = async (key, value, reads, slice = null) => {
    const { root, list: all } = await tagList(key, value, reads);
    const list = slice ? all.slice(slice[0], slice[1]) : all;
    const pages = pagesOf(root, list);
    const got = await pagesRead(root, pages, reads);
    const refs = list.map(([b]) => { const x = got.get(Math.floor(b / root.page))[b % root.page]; return [null, x.at, x.length, null, 0, x.big]; });
    return { refs, records: list.reduce((n, [, r]) => n + r, 0) };
  };
  // What a query would read of a copy that isn't read yet: { bytes, requests }. Its
  // directory as far as it's read already; below a piece that isn't, nothing more is
  // counted (it's at least what's said). (Blocks read together as kindReads does.)
  const copyCost = async (within, filter, reads) => {
    const { refs, want } = await copyRefs(within, filter, reads);
    let bytes = 0, requests = 0;
    const blocks = [];
    const walk = async (list) => {
      for (const r of list) {
        if (!named(r, want) || !within(r[0]) || !mightHave(r[3], filter)) continue;
        const key = `k${r[4] ? "d" : "b"}${r[1]}`;
        if (!r[4]) { if (!cache.has(key)) blocks.push(r); continue; }
        if (cache.has(key)) { const got = await cache.get(key).catch(() => null); if (got) { await walk(from(got, r[6])); continue; } }
        bytes += r[2];
        requests++;
      }
    };
    await walk(from(refs, [0, 0]));
    blocks.sort((a, b) => a[1] - b[1]);
    for (let i = 0; i < blocks.length; i++) {
      bytes += blocks[i][2];
      if (!i || blocks[i][1] - (blocks[i - 1][1] + blocks[i - 1][2]) > GAP) requests++;
    }
    return { bytes, requests };
  };
  // What reading these themes of a tile takes, of what isn't read yet: { bytes, requests }.
  const themeCost = (t, need, inBox = null) => {
    let bytes = 0, requests = 0, end = -Infinity;
    const us = unitsOf(t);
    for (let k = 0; k < unitCount(us); k++) {
      if (!wantUnit(t, us, k, need, inBox) || cache.has(unitKey(t, us, k))) continue;
      bytes += unitBytes(us, k);
      if (unitAt(us, k) - end > GAP) requests++; // (as loadThemes reads them: runs at most GAP apart)
      end = unitAt(us, k) + unitBytes(us, k);
    }
    return { bytes, requests: t.blocks ? requests : bytes ? 1 : 0 };
  };
  // The copy or the tiles, by what each would read that isn't read yet (bytes, and
  // requests as REQUEST bytes each): { copy: whether the copy, costs: [copy's, tiles'] }.
  // A query by the copy still reads, from the tiles, the themes the copy leaves out
  // (`inCopy`: its themes). What says what the tiles need (heads or columns) is read by
  // either. (On the planet, Toronto's parks: 5 MB of the copy's directory before a block,
  // its top a tree over many kinds, their summaries capped; the tiles 1.8 MB. Ontario's
  // hospitals: the copy, 2.4 MB in 19 requests, not the tiles' 16 MB in 766.)
  // (Saying what the copy takes can itself read megabytes of its directory: Waterloo's
  // addresses, of no kind, 751 of its 894 pieces, 3 MB, for the tiles to win (#1000). So of
  // a lot, the tiles' first, and the tiles if it's over half of what the copy could save.)
  // (coarse: as the query's, coarseShapes: the huge shapes it reads early their outlines.)
  const choose = async (tiles, within, filter, skipOf, inCopy, quick, reads, coarse = false) => {
    const cost = (x) => x.bytes + x.requests * REQUEST;
    const needed = (async () => {
      const unread = tiles.filter((t) => !cache.has(`${t.tip}h`));
      const fromColumns = index.columns && unread.length >= columns ? await needsFromColumns(unread, filter, reads, 0, true) : null;
      return Promise.all(tiles.map(async (t) => (await loadFor(t.tip, filter, false, reads, null, skipOf(t), quick, fromColumns?.get(t.tip) ?? null, true, within, coarse)).need));
    })();
    needed.catch(() => {}); // (thrown where it's awaited)
    const directory = await unreadPieces(within, filter).catch(() => 0);
    const costOfCopy = () => copyCost(within, filter, reads).catch(() => null);
    const early = directory < longDirectory ? costOfCopy() : null;
    const needs = await needed;
    const sum = (rest) => tiles.reduce((a, t, i) => { const x = themeCost(byTip.get(t.tip), needs[i] & rest, within); return { bytes: a.bytes + x.bytes, requests: a.requests + x.requests }; }, { bytes: 0, requests: 0 });
    const tilesAll = sum(~0), besides = sum(~inCopy);
    const copy = early ? await early : directory * 2 > cost(tilesAll) - cost(besides) ? null : await costOfCopy();
    if (!copy) return { copy: false, costs: [null, tilesAll] };
    const byCopy = { bytes: copy.bytes + besides.bytes, requests: copy.requests + besides.requests };
    return { copy: cost(byCopy) < cost(tilesAll), costs: [byCopy, tilesAll] };
  };
  // Whether the copy is the cheaper without the box's tiles listed to compare: it holds every
  // theme the filter needs, and costs less than their list alone (its unread pieces, the
  // least the tiles would take). France's museums: 3.4 MB of list and columns, to choose the
  // copy. (Only for a long list: a city's is one small read, quicker than asking first.)
  const copySure = async (wanted, within, filter, reads) => {
    if (!pieced) return false;
    const unread = pieces.filter((p) => !p.tiles && (!inRegion || inRegion(p.box)) && wanted(p.box));
    const list = unread.reduce((n, p) => n + p.length, 0) + REQUEST;
    if (list < longList || ~(await coverBits(filter)) & ((1 << THEMES.length) - 1)) return false;
    const copy = await copyCost(within, filter, reads).catch(() => null);
    return !!copy && copy.bytes + copy.requests * REQUEST < list;
  };

  // The pieces' list (pieced): each one's box, where it starts, its length, and (once
  // read) the promise of its tiles.
  let at = 0;
  const pieces = (pieced?.list || []).map((e) => {
    const p = { box: pieceBox(pieced.zoom, e.length === 3 ? e.slice(0, 2) : null), at, length: e.at(-1), tiles: null };
    at += p.length;
    return p;
  });
  // The tiles `within` takes, in the list's order: with pieces, those of the pieces it
  // meets (read now if they aren't: neighbours, at most GAP apart, in one request,
  // added to `reads`).
  // A region's cut of a build (#592, tools/goblin/region.mjs): only what its box needs
  // was kept, so only tiles that meet it are read, and a query's box is cut to it.
  // A place's cut (--place): its outline's parts' boxes (region.boxes), and of the tiles
  // they meet only those the outline meets (region.tiles: where each starts in the pack).
  const region = index.region?.bbox || null;
  const toRegion = (b) => [Math.max(b[0], region[0]), Math.max(b[1], region[1]), Math.min(b[2], region[2]), Math.min(b[3], region[3])];
  const empty = (b) => b[0] > b[2] || b[1] > b[3];
  const regionBoxes = index.region?.boxes || null;
  const inRegion = regionBoxes ? meetsAny(regionBoxes) : region ? (b) => intersects(b, region) : null;
  const regionTiles = index.region?.tiles ? new Set(index.region.tiles) : null;
  // A query's box and boxes, cut to a region's: null where none of it's left.
  // (A place's cut: the query's boxes, each cut to each of the outline's parts'.)
  const clipped = (bbox, boxes) => {
    if (!region) return { bbox, boxes };
    if (regionBoxes) boxes = (boxes || [bbox]).flatMap((q) => regionBoxes.map((r) => [Math.max(q[0], r[0]), Math.max(q[1], r[1]), Math.min(q[2], r[2]), Math.min(q[3], r[3])]));
    bbox = toRegion(bbox);
    if (boxes) boxes = boxes.map(toRegion).filter((b) => !empty(b));
    return empty(bbox) || boxes?.length === 0 ? null : { bbox, boxes };
  };
  const tileList = async (wanted, reads = []) => {
    const within = inRegion ? (b) => inRegion(b) && wanted(b) : wanted;
    const kept = regionTiles ? (t) => regionTiles.has(t.offset) && within(t.bbox) : (t) => within(t.bbox);
    if (!pieced) return index.tiles.filter(kept);
    const want = pieces.filter((p) => within(p.box));
    const unread = want.filter((p) => !p.tiles);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      while (b + 1 < unread.length && unread[b + 1].at - (unread[b].at + unread[b].length) <= GAP) b++;
      const start = unread[a].at, length = unread[b].at + unread[b].length - start;
      const read = [`${base}|tiles ${start}`, length, true];
      reads.push(read);
      const got = rangeOf("tile pieces", pieced.file, start, length).then((r) => { if (r.fromCache) read[2] = false; return r.bytes; });
      for (let i = a; i <= b; i++) {
        const p = unread[i];
        p.tiles = got.then(async (bytes) => {
          const got = decodePiece(await gunzipBytes(bytes.subarray(p.at - start, p.at - start + p.length)), !!pieced.parts);
          const list = pieced.parts ? got.tiles : got;
          if (pieced.parts && fromPieces) learnParts(got.parts);
          know(list);
          return list;
        });
        p.tiles.catch(() => { p.tiles = null; });
      }
      a = b;
    }
    return (await Promise.all(want.map((p) => p.tiles))).flat().filter(kept).sort((x, y) => x.at - y.at);
  };
  // What the sidecar holds: its data's extent, else (older ones) its tiles'.
  const whole = index.extent || pieced?.extent || index.tiles.reduce((a, t) => [Math.min(a[0], t.bbox[0]), Math.min(a[1], t.bbox[1]), Math.max(a[2], t.bbox[2]), Math.max(a[3], t.bbox[3])], [180, 90, -180, -90]);
  const extent = region ? toRegion(whole) : whole;
  // (boxes: only those that meet one of them too, a place's outline's.)
  const tilesFor = async (bbox, reads, boxes = null) => {
    const near = boxes && meetsAny(boxes);
    return (await tileList((b) => intersects(b, bbox) && (!near || near(b)), reads)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes }));
  };
  // What reading every theme of a box's tiles takes: their heads and
  // themes, not their huge shapes (read only for the features a query keeps).
  // The world's z0 tile alone has 35 MB of them, in every place's box.
  // (What a query reads is less, and with the by-kind copy much less: query's plan says.)
  const tileBytes = async (bbox) => {
    const ts = await tileList((b) => intersects(b, bbox));
    return ts.reduce((n, t) => n + (t.chunks ? t.head + (t.wayNames || 0) + t.chunks.reduce((m, c) => m + c, 0) : t.bytes), 0);
  };

  // What any query in `bbox` reads of the tiles (a region's cut, #592, tools/goblin/region.mjs),
  // read and not kept: every tile's head and themes, and the huge shapes of what
  // may be in the box (their first part's box meets it, or has none). Not decoded but the
  // heads. Ranges at most GAP apart are read as one, and what's between them with them:
  // a query reads neighbours so (loadThemes, loadBigs).
  // (boxes: a place's, its outline's parts' (bbox all of them): their tiles that `meets`,
  // its outline's test, says. Those tiles' starts are kept, the cut's region.tiles.)
  const cut = async (bbox, onProgress, { boxes = null, meets = null } = {}) => {
    const inBoxes = boxes ? meetsAny(boxes) : (b) => intersects(b, bbox);
    const ts = (await tileList((b) => intersects(b, bbox) && inBoxes(b))).filter((t) => !meets || meets(t.bbox));
    const ranges = [], left = [], seen = new Set();
    const nears = (boxes || [bbox]).map((b) => (COARSE ? widened(b, COARSE.metres) : b));
    const reachesAny = (g) => nears.some((b) => reaches(g, b));
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, ts.length) }, async () => {
      while (next < ts.length) {
        const t = ts[next++];
        const { head } = await loadHead(t, []);
        cache.delete(`${t.tip}h`);
        const body = t.offset + t.head + (t.wayNames || 0);
        ranges.push([body, t.chunks.reduce((n, c) => n + c, 0)]);
        for (const [key, parts] of bigsOf(t, head)) {
          const b = parts[0].bbox;
          if (b && !inBoxes(b)) continue;
          seen.add(key);
          // (Its coarse outline, where it has one, says whether it reaches the box: if not,
          // that alone, and the cut says so (left). A country's, its box over the region's.
          // A group's, #901, outline alone too, whether it reaches or not: a treaty's, a time
          // zone's, a route_master's, most of what a cut's huge shapes were. The map draws
          // its members, not it, js/shared/filters.js GROUPS.)
          const group = parts[0].type === "r" && GROUPS.has(parts[0].tags?.type);
          if (parts.c && COARSE && (group || !reachesAny(await loadBig(parts.c, [])))) {
            ranges.push([parts.c.start, parts.c.length]);
            left.push(key);
            continue;
          }
          for (const p of parts.c ? [...parts, parts.c] : parts) ranges.push([p.start, p.length]);
        }
        onProgress?.({ phase: "heads", done: ++done, total: ts.length });
      }
    }));
    const runs = [];
    for (const [s, l] of ranges.filter(([, l]) => l > 0).sort((a, b) => a[0] - b[0])) {
      const last = runs.at(-1);
      if (last && s - (last[0] + last[1]) <= GAP) last[1] = Math.max(last[1], s + l - last[0]);
      else runs.push([s, l]);
    }
    let k = 0, read = 0;
    await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, runs.length) }, async () => {
      while (k < runs.length) {
        const [s, l] = runs[k++];
        await range("a cut", s, l);
        read += l;
        onProgress?.({ phase: "tiles", done: k, total: runs.length, bytes: read });
      }
    }));
    return { tiles: ts.length, bytes: read, left: left.sort(), starts: ts.map((t) => t.offset).sort((a, b) => a - b), bigs: seen };
  };

  // What a region's cut keeps of the huge shapes its by-kind copy's blocks list (#1059: their
  // big lists, `lists`), as cut keeps its tiles': each one's shape, or, where its coarse outline
  // doesn't reach the region, that alone (left: the cut's index.json says so). Read through
  // the fetch, not kept here. { left, bytes }. (done: those cut kept for the tiles already.)
  const cutBigs = async (lists, { bbox, boxes = null, done = new Set() } = {}) => {
    const all = new Map();
    for (const list of lists) for (const [key, parts] of blockBigs(list)) if (!all.has(key) && !done.has(key)) all.set(key, parts);
    const nears = (boxes || [bbox]).map((b) => (COARSE ? widened(b, COARSE.metres) : b));
    const reachesAny = (g) => nears.some((b) => reaches(g, b));
    const ranges = [], left = [];
    const keys = [...all.keys()];
    // (Their coarse outlines, neighbours in one request, TILES_AT_ONCE at a time.)
    const outline = COARSE ? await loadBigs(keys.map((key) => all.get(key).c).filter(Boolean), [], TILES_AT_ONCE) : null;
    let k = 0;
    await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, keys.length) }, async () => {
      while (k < keys.length) {
        const key = keys[k++], parts = all.get(key);
        if (parts.c && COARSE && !reachesAny(await outline(parts.c, []))) {
          ranges.push([parts.c.start, parts.c.length]);
          left.push(key);
          continue;
        }
        for (const p of parts.c ? [...parts, parts.c] : parts) ranges.push([p.start, p.length]);
      }
    }));
    const runs = [];
    for (const [s, l] of ranges.filter(([, l]) => l > 0).sort((a, b) => a[0] - b[0])) {
      const last = runs.at(-1);
      if (last && s - (last[0] + last[1]) <= GAP) last[1] = Math.max(last[1], s + l - last[0]);
      else runs.push([s, l]);
    }
    let r = 0, bytes = 0;
    await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, runs.length) }, async () => {
      while (r < runs.length) { const [s, l] = runs[r++]; await range("a cut's huge shapes", s, l); bytes += l; }
    }));
    return { left: left.sort(), bytes, shapes: all.size };
  };

  // The columns' directory, read now: a query over a big box needs it first.
  if (index.columns) colIndex().catch(() => {});
  if (hasKinds && kindTiles < Infinity) copyIndex().catch(() => {});

  // Relations' shapes (#646), from their members in the tiles read: their ways' shapes,
  // nodes' points, and member relations' members (a route_master's routes'), three levels.
  // rels: [feature, record] each; their shapes set on the features.
  const assemble = async (rels, tiles, reads, signal) => {
    if (!rels.length || !tiles.length) return;
    const got = new Map(); // "w123": a shape, "n1": a point, "r5": a relation's record
    let ask = new Set(), themes = 0;
    // (Only the tiles that meet a relation's box, which its members are in (a few metres
    // more, for rounding), not all the query's: peaks in Canada, one of them a relation of
    // two nodes, read its 6,673 tiles for them. One without a box: all.)
    const boxes = [];
    const near = (t) => { const b = byTip.get(t.tip).bbox; return boxes.some((x) => !x || intersects(b, x)); };
    const want = (r) => { boxes.push(r.b ? widened(r.b, 5) : null); themes |= memberThemes(r.tags); for (const [t, id] of r.m || []) if (!got.has(t + id)) ask.add(t + id); };
    for (const [, r] of rels) want(r);
    for (let level = 0; level < 3 && ask.size; level++) {
      const keys = ask;
      ask = new Set();
      const filter = (tags, type, id) => keys.has(type[0] + id);
      const huge = [], around = tiles.filter(near);
      let k = 0;
      await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, around.length) }, async () => {
        while (k < around.length) {
          const t = around[k++];
          signal?.throwIfAborted();
          // (Only the themes its members are likely in: #646.)
          const tt = byTip.get(t.tip);
          const { records } = await loadThemes(tt, themes, reads, filter);
          const big = tt.big ? bigsOf(tt, (await loadHead(tt, reads)).head) : null;
          for (const m of records) {
            const key = m.t + m.id;
            if (got.has(key)) continue;
            if (m.t === "r") { got.set(key, m); want(m); }
            else if (m.t === "n") got.set(key, m.p || m.g?.coordinates || null);
            else {
              // (Or its coarse outline, where a region's cut has that alone: #905.)
              const b = !m.g && (big?.get(key)?.find((x) => x.kind === "g") || (LEFT.has(key) && big?.get(key)?.c));
              if (b) huge.push([key, b]); else got.set(key, m.g || null);
            }
          }
        }
      }));
      for (const [key, b] of huge) if (!got.get(key)) got.set(key, await loadBig(b, reads));
    }
    for (const [f, r] of rels) {
      const { geometry, missing } = relationShape(r, (t, id) => got.get(t + id) || null);
      if (geometry) f.geometry = geometry;
      if (missing) f.properties["@missing"] = missing;
    }
  };
  return {
    // A query's features biggest first (#856), by size(f): pois' size_m2 (js/sql/reader.js
    // sizeOf), exact for each it gives. q: query's (a kind's: the by-kind copy's, whose refs
    // say the most their rows' can be). { next(n, signal) -> { features, done } }: the next n
    // at least (done: none left), or null if the copy can't say (none, a build before #856,
    // every kind's). The themes the copy hasn't for the filter, from the tiles, at first, as
    // query reads them. The copy's refs read the most first, a few, then twice as many each
    // time, till nothing unread can be bigger than the n it has. (A relation the reader makes
    // of its members: as tagged's, only its own shape.) by "pop": the most popular first
    // (#869), size(f) its popularity, the refs' pop their bound, each row's exact as it is.
    async biggest({ bbox, boxes = null, filter, signal, ...rest }, size, by = "size") {
      // (A region's cut: by its own copy, where it has one, #1058, its box cut to the region's.)
      if (region) {
        const c = clipped(bbox, boxes);
        if (!c) return { async next() { return { features: [], done: true }; } };
        ({ bbox, boxes } = c);
      }
      if (!hasKinds || !filter || (Array.isArray(filter.keys) && !filter.keys.length && !filter.anyOf)) return null;
      const within = boxes ? meetsAny(boxes) : (b) => intersects(b, bbox);
      const reads = [];
      const { files, refs, want } = await copyRefs(within, filter, reads);
      const passes = (r) => named(r, want) && within(r[0]) && mightHave(r[3], filter);
      const top = from(refs, [0, 0]).filter(passes);
      const at = by === "pop" ? 9 : 8, bound = (r) => (r[at] == null ? Infinity : by === "pop" ? r[at] : codeArea(r[at]));
      if (top.some((r) => r[at] == null)) return null;
      const others = ~(await coverBits(filter)) & ((1 << THEMES.length) - 1);
      const q = { bbox, ...(boxes ? { boxes } : {}), filter, ...rest };
      // [size, exact, feature]: a row's size before its shape is read is its box's, at most.
      const seen = new Set(), cands = [];
      const add = (fs) => {
        for (const f of fs) {
          if (seen.has(f.id)) continue;
          seen.add(f.id);
          cands.push([size(f), by === "pop" || !f.properties["@later"] || (f.tags || f.properties)["@size"] != null, f]);
        }
      };
      let first = !!others;
      const pending = top.map((r) => [bound(r), r]);
      const api = this;
      return {
        async next(n, sig = signal) {
          if (first) { first = false; add((await api.query({ ...q, besides: true, signal: sig })).features); }
          const out = [];
          // (batch: blocks, twice as many each time some are read; directories as they come.)
          for (let batch = Math.max(4, n); ;) {
            for (;;) {
              pending.sort((a, b) => b[0] - a[0]);
              cands.sort((a, b) => b[0] - a[0]);
              const bound = pending.length ? pending[0][0] : -Infinity;
              while (out.length < n && cands.length && cands[0][0] >= bound && cands[0][1]) out.push(cands.shift()[2]);
              if (out.length >= n || !cands.length || cands[0][0] < bound) break;
              // (Its shape, to say: those that may be bigger than what's left, at once.)
              const best = cands.find((c) => c[1])?.[0] ?? -Infinity;
              const unsure = cands.filter((c) => !c[1] && c[0] >= Math.max(bound, best));
              await api.shapesFor(unsure.map((c) => c[2]), { signal: sig });
              for (const c of unsure) { c[0] = size(c[2]); c[1] = true; }
            }
            if (out.length >= n || !pending.length) return { features: out, done: !pending.length && !cands.length };
            // (What can't be in this n, not read now: a ref no bigger than the n-th it has.)
            const sure = cands.filter((c) => c[1]).map((c) => c[0]);
            const floor = sure.length >= n - out.length ? sure[n - out.length - 1] : -Infinity;
            const pick = pending.filter(([b]) => b > floor).slice(0, batch);
            if (pick.some((p) => p[1][4] === 0)) batch *= 2;
            for (const p of pick) pending.splice(pending.indexOf(p), 1);
            const dirs = pick.map((p) => p[1]).filter((r) => r[4] > 0), blocks = pick.map((p) => p[1]).filter((r) => r[4] === 0);
            sig?.throwIfAborted();
            await Promise.all([
              (async () => {
                if (!dirs.length) return;
                const got = kindReads(files, dirs.map(([, at, length]) => ({ key: `kd${at}`, at, length })), (bytes) => JSON.parse(new TextDecoder().decode(bytes)), reads);
                for (const r of dirs) for (const x of from(await got.get(`kd${r[1]}`), r[6])) if (passes(x)) pending.push([bound(x), x]);
              })(),
              blocks.length ? api.query({ ...q, blocks, signal: sig }).then((fc) => add(fc.features)) : null,
            ]);
          }
        },
      };
    },
    // The shapes a query with later left out, of these of its features ("@later"): read
    // and set, in place. (Others: as they are.) { stats: { reads } }.
    async shapesFor(features, { signal } = {}) {
      const reads = [];
      const todo = features.map((f) => [f, deferred.get(f)]).filter(([, d]) => d);
      const huge = todo.filter(([, d]) => d.huge);
      const bigOf = await loadBigs(huge.flatMap(([, d]) => d.huge), reads, MAX_REQUESTS);
      for (const [f, { r, huge: parts }] of huge) {
        signal?.throwIfAborted();
        const got = { g: r.g, o: r.o };
        for (const b of parts) got[b.kind] = await bigOf(b, reads);
        delete f.properties["@coarse"];
        setShape(f, got.g, got.o, r.p);
      }
      // (Relations by the tiles of the query that kept them: their members read from those.)
      const byTiles = new Map();
      // (tiles null: not listed yet, that query's listed() says; #869.)
      for (const [f, d] of todo) { const k = d.tiles || d.listed; if (k) { if (!byTiles.has(k)) byTiles.set(k, []); byTiles.get(k).push([f, d.r]); } }
      for (const [k, rels] of byTiles) await assemble(rels, typeof k === "function" ? await k(reads) : k, reads, signal);
      for (const [f] of todo) { deferred.delete(f); delete f.properties["@later"]; }
      return { stats: { reads } };
    },
    // (popularity: "@pop" where the records carry theirs, #869: none to look up by area.)
    info: { ...index.source, goblin: base, ...(index.popularity && { popularity: index.popularity }), ...(COARSE && { coarse: COARSE.metres }), tileCount: pieced ? index.tiles.count : index.tiles.length, size: pieced ? pieced.bytes : index.tiles.reduce((n, t) => n + t.bytes, 0), ...(region && { region: index.region }) },
    extent,
    tilesFor,
    tileBytes,
    cutBigs,
    cut,
    // A key's counts (#523) in the tiles `bbox` (or `boxes`) meets: per tile, { tip, zoom,
    // bbox, entries ([value, types, themes]: js/goblin/columns.js), counts (each entry's) },
    // only tiles with the key, and exact: whether true's and null's are exact (#585: older
    // builds' count all the records that may have the key). Null where the sidecar has no counts.
    async counts({ key, bbox, boxes = null, reads = [] }) {
      if (!(index.columns?.counts || index.columns?.pieces?.counts) ) return null;
      const ts = await tileList(boxes ? meetsAny(boxes) : (b) => intersects(b, bbox), reads);
      const [entries, counts] = await Promise.all([loadColumn(key, ts, reads), loadColumn(key, ts, reads, COUNTS)]);
      return ts.filter((t) => entries.get(t.tip).length).map((t) => ({ tip: t.tip, zoom: t.zoom, bbox: t.bbox, entries: entries.get(t.tip), counts: counts.get(t.tip), exact: index.columns.exact === 1 }));
    },
    // Whether relation() can say (#685): builds before it, and a region's cut, have no
    // relations.bin.
    hasRelations: !!index.relations && !region,
    // (And ways and nodes, every one, #798: ways.bin, nodes.bin.)
    hasWays: !!index.ways && !region,
    hasNodes: !!index.nodes && !region,
    // Whether query's tagged can say (#730): builds before the tag index have none.
    hasTags: !!TAGS,
    // A tag's records (value "*": any value), as the tag index counts them, as of the
    // build: { records, blocks, bytes (of the copy's, to read them) }.
    // What listing a box's (or its boxes') tiles would read first: the list's pieces that
    // aren't read yet, bytes. Reads nothing.
    listNeeds(bbox, boxes = null) {
      const meets = boxes ? meetsAny(boxes) : (b) => intersects(b, bbox);
      return pieced ? pieces.reduce((n, p) => n + (!p.tiles && meets(p.box) ? p.length : 0), 0) : 0;
    },
    // What reading a tag's blocks (slice: [start, end] of them) would read first, its
    // index's pages not read yet, before their blocks' lengths are known: { blocks (all of
    // the tag's), these (the slice's), pages, pageBytes }. (A key alone, anywhere, can be thousands of pages.)
    async tagPlan(key, value = "*", slice = null, reads = []) {
      if (!TAGS) throw new Error("goblin: this build has no tag index (tags.bin)");
      const { root, list } = await tagList(key, value, reads);
      const some = slice ? list.slice(slice[0], slice[1]) : list;
      // (Its pages as read, in runs: what's between them too.)
      const runs = pageRuns(root, pagesOf(root, some)).filter((r) => { const [file, at] = tagsAt(r.at); return !onDisk(file, at, r.length); });
      return { blocks: list.length, these: some.length, pages: runs.reduce((n, r) => n + r.pages.length, 0), requests: runs.length, pageBytes: runs.reduce((n, r) => n + r.length, 0) };
    },
    // Whether the tag index has every feature with the key (#789: tags.bin's outside 0):
    // true, or false (some it doesn't hold: roads, buildings, points of it).
    async tagComplete(key, reads = []) {
      if (!TAGS) throw new Error("goblin: this build has no tag index (tags.bin)");
      const root = await tagsRootOf(reads);
      return root.keys.get(key)?.outside === 0;
    },
    // What the tag index's root says of keys (#872): key -> { records, outside, values },
    // or null (no record of the copy's has it: the index can't say if any outside do).
    async tagKeys(keys, reads = []) {
      if (!TAGS) throw new Error("goblin: this build has no tag index (tags.bin)");
      const root = await tagsRootOf(reads);
      return Object.fromEntries(keys.map((k) => { const s = root.keys.get(k); return [k, s ? { records: s.records, outside: s.outside, values: s.values } : null]; }));
    },
    async tagCount(key, value = "*", reads = []) {
      if (!TAGS) throw new Error("goblin: this build has no tag index (tags.bin)");
      const { refs, records } = await taggedBlocks(key, value, reads);
      return { records, blocks: refs.length, bytes: refs.reduce((n, r) => n + r[2], 0) };
    },
    // A relation by its id, anywhere (#685): query's answer for its tile, the relation alone
    // (or none: no relation has the id), its reads with relations.bin's. relations.bin
    // (js/goblin/relations.js) says the tile: its root, then a block, read once each.
    async relation(id, opts = {}) {
      return this.byId("relation", id, opts);
    },
    // A relation, way or node by its id, anywhere (#685, #798), as relation: ways.bin and
    // nodes.bin say a way's or node's tile, as relations.bin a relation's, through a page.
    async byId(type, id, { shapes = true, members = false, signal } = {}) {
      const file = { relation: "relations", way: "ways", node: "nodes" }[type];
      const rel = index[file];
      if (!rel || region) throw new Error(`goblin: this build can't look up ${file} by id (no ${file}.bin)`);
      const reads = [];
      const read = async (what, key, at, length) => {
        const fresh = !cache.has(key);
        const entry = [`${base}|${what} ${at}`, length, fresh];
        reads.push(entry);
        return cached(key, async () => {
          // (In parts, relations.N.bin…: the build's since its ways.bin, 1 GB, came whole
          // for a range, as tags.bin's did, #743. Before: one file.)
          const [f, inFile] = rel.parts ? inParts(file, rel.parts, at) : [rel.file, at];
          const r = await rangeOf(what, f, inFile, length);
          if (r.fromCache) entry[2] = false;
          return gunzipBytes(r.bytes);
        });
      };
      // (relations.bin: its root; ways.bin and nodes.bin: their top, then a page, a root.)
      const K = { relation: "R", way: "W", node: "N" }[type];
      let root;
      if (rel.top) {
        const top = decodeTop(await read(`${file} top`, `${K}t`, 0, rel.top), rel.top);
        const p = relationBlock(top.firsts, id);
        root = p < 0 ? null : decodeRelationsRoot(await read(`${file} page`, `${K}p${p}`, top.starts[p], top.lengths[p]), top.blocksAt[p]);
        if (root) root.key = `${K}p${p}.`;
      } else root = decodeRelationsRoot(await read(`${file} root`, K, 0, rel.root), rel.root);
      const b = root ? relationBlock(root.firsts, id) : -1;
      const entry = b < 0 ? null : entryIn(await read(file, `${K}${root.key || ""}${b}`, root.starts[b], root.lengths[b]), root.firsts[b], id, !!rel.block);
      const none = (stats = {}) => ({ type: "FeatureCollection", features: [], stats: { ...stats, reads: [...reads, ...(stats.reads || [])] } });
      if (entry === null) return none();
      const { zoom, col, row, theme } = tileOf(entry.value);
      const bbox = bboxFromBox(tileBounds(zoom, col, row));
      const mid = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
      const t = (await tileList((x) => intersects(x, mid), reads)).find((x) => x.zoom === zoom);
      if (!t) return none();
      // (Its theme alone: poi's, every piece; a way's or node's, its piece, #798.)
      const filter = (tags, t, rid) => t === type && (rid === undefined || rid === id);
      const piece = type !== "relation" && theme === 0 && entry.block > 0 && t.pieces?.length >= entry.block ? entry.block - 1 : -1;
      const themes = piece >= 0 ? 1 | (1 << (PIECE + piece)) : theme === 0 ? ~((1 << PIECE) - 2) : 1 << theme;
      // (Its block of the theme alone, where relations.bin says it: a theme in blocks, #724,
      // R4's routes 84 of them, 3.3 MB, for the one.)
      const block = theme > 0 && entry.block > 0 && t.blocks?.[theme]?.length >= entry.block ? [theme, entry.block - 1] : null;
      const got = await this.query({ bbox, filter, tips: new Set([t.tip]), themes, shapes, members, signal, ...(block && { oneBlock: block }) });
      got.stats.reads = [...reads, ...got.stats.reads];
      for (const [, n, net, req = 1] of reads) { got.stats.bytes += n; if (net) { got.stats.downloaded += n; got.stats.requests += req; } }
      return got;
    },
    // Reads the heads of the tiles `bbox` needs, for a query that's about to come
    // (while the place's outline is read, say).
    prefetch,
    // everything: read every theme (a filter by ID, which a tile's head can't answer);
    // names: the names the filter looks for (js/goblin/themes.js hintsOf). quick: what's quick to read, for a first answer
    // (What's here, #269): not the routes of the tiles above the deepest ones (long
    // routes, megabytes of them in a city), nor the features with huge shapes.
    // boxes: smaller boxes in `bbox` to keep to (js/map/core/near.js): only their tiles
    // are read, each once, and only what's in one of them kept.
    // plan: what it would read, not read: { bytes (its themes' and the copy's blocks,
    // not huge shapes), stats } (what it reads to say: heads or columns, directories).
    // shapes: false, a feature's huge shape isn't wanted (the SQL page, a query without
    // pois' shape): not read, its simplified outline or its point in its place (#537).
    // coarseShapes: a huge shape's coarse outline in its place, where the build wrote them
    // (#905: info.coarse, their error in metres): "@coarse" says so, and shapesFor reads
    // the shape whole. Areas only: a line's length is its whole shape's. (A map zoomed out: its countries without their every bay.)
    // tips: only these tiles (a Set of tips), from the tiles alone, not a copy (the SQL
    // page's first batch for a query with a limit: the tiles with the most matches).
    // themes: only these themes of them (bits; poi's pieces' too, to read them), as relation's.
    // points: only the features whose point ("@point", else their shape's label point) is
    // in the box are wanted (the SQL page's pois, without intersects): one whose point
    // isn't has no huge shape read nor its shape made from its members (#779), and comes
    // with its outline or point, as with shapes: false. Not with ring.
    // tagged: [key, value] (value "*": any): the features with the tag, from the by-kind
    // copy's blocks the tag index says have it (#730: hasTags), not the tiles, in any box:
    // only the copy's themes (poi, land, routes, and the roads, buildings and small points
    // it holds for a rare key, #752), and a relation's shape only its own.
    // ring: every feature whose shape meets the box, not only those in its box's tiles
    // (#719): a tile holds what's there by its point, and a shape sticks out of its tile
    // by less than the tile's own size (France's 13.96M: at most 0.9986 of its width), so
    // the tiles that meet the box, and each zoom's ring of tiles round them. (The copy's
    // blocks and the tiles' themes' blocks have their records' whole boxes: no ring.)
    // later: a feature's huge shapes and a relation's shape from its members not read now:
    // it comes with its outline or point, as with shapes: false, and "@later", and
    // shapesFor(features) reads them, for those that need them (the SQL page's rows whose
    // shape SQLite reads, #860). Its point ("@point") is the same either way.
    // linked: of the routes, route masters and waterways (lines made of their members), only
    // those something else kept in the box names as a parent, or a parent's parent (#779:
    // What's here's full answer, where the others are long routes passing through the box's
    // tiles, not near it; their huge shapes and members not read).
    // tagsApart: each feature's tags as f.tags, the record's own object (not to be changed), its
    // properties only what's the reader's ("@type", "@id", …): no copy of each one's tags, for
    // the SQL page's tens of thousands of rows (#814).
    async query({ tagged = null, bbox, boxes = null, filter, ring = false, everything = false, names = null, quick = false, plan = false, shapes: wantShapes = true, coarseShapes = false, members: wantMembers = false, tips = null, themes: onlyThemes = null, points = false, copy: mayCopy = true, later = false, linked = false, tagsApart = false, blocks = null, besides = false, oneBlock = null, onProgress, signal } = {}) {
      const box = bbox, asked = boxes ? meetsAny(boxes) : (b) => intersects(b, box); // (before a cut's own)
      if (region) {
        const c = clipped(bbox, boxes);
        if (c) ({ bbox, boxes } = c);
        else {
          const stats = { themes: 0, tiles: 0, extraTiles: 0, bytes: 0, downloaded: 0, requests: 0, reads: [], incompleteRelations: 0, outsideRelations: 0, outsideRegion: true };
          return plan ? { bytes: 0, themes: {}, stats: { ...stats, copyBytes: 0 } } : { type: "FeatureCollection", features: [], stats };
        }
      }
      const within = boxes ? meetsAny(boxes) : (b) => intersects(b, bbox);
      // (oneBlock: [theme, its block's place], that one alone of the theme's blocks: relation's.)
      if (oneBlock) within.block = oneBlock;
      // (points: only the features whose point, a row's on the SQL page, is in the box are
      // wanted, #779. Their huge shapes not read early, beside the themes (by their tags and
      // boxes): only once their records say their points are in it. And a routes block
      // whose rows' points miss the box, not read, whatever its shapes reach: #724.)
      const byPoints = points && !ring;
      // (coarseShapes: a huge shape's coarse outline, where the build has them (#905), not
      // the shape: "@coarse" its error in metres; shapesFor reads the shape.)
      const byCoarse = coarseShapes && !!COARSE && wantShapes && !quick;
      // (Packs from before #933 have the boxes of their lines' middle points, not the points
      // halfway along them, which rows have now: not used.)
      if (byPoints && index.midway) within.points = within;
      const pieceReads = []; // (the tiles' pieces it read, if any)
      // (blocks: these of the by-kind copy, as refs, alone: biggest's, as tagged's.)
      const given = tagged ? (await taggedBlocks(tagged[0], tagged[1], pieceReads, tagged.length > 2 ? [tagged[2], tagged[3]] : null)).refs : blocks;
      // (ring: a tile, or a piece of the tiles' list, by its box grown by its own size each
      // way: a piece's tiles are as big as it, or smaller.)
      const ringed = ring ? (b) => { const w = b[2] - b[0], h = b[3] - b[1]; return within([b[0] - w, b[1] - h, b[2] + w, b[3] + h]); } : null;
      const listed = async (reads) => (boxes || ring ? (await tileList(ringed || within, reads)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes })) : await tilesFor(bbox, reads));
      // (Not for a filter of no keys, every kind's, #724: the copy can't narrow it, and only
      // choosing would read its index, 2.8 MB in a 400 m box of Waterloo.)
      const anyKind = Array.isArray(filter?.keys) && !filter.keys.length && !filter.anyOf;
      // (copy: false, the tiles alone: a has_tag() without a kind, whose plan of the copy
      // would read much of its directory to say what it costs, #806.)
      const copyMay = mayCopy && hasKinds && !everything && !names && !quick && !tips && !anyKind;
      // (sure: the copy, the box's tiles not even listed: #869, copySure.)
      const sure = !given && !besides && copyMay && choosing && kindTiles === 0 && onlyThemes === null && await copySure(ringed || within, within, filter, pieceReads);
      // (tips, all already known: their tiles, the box's not listed. A relation by its id in
      // a tile of zoom 0, a country's: its box the world's, every piece of the tiles' list,
      // 9.6 MB of a planet's, read for the one tile it had.)
      const known = tips && !quick && [...tips].every((tip) => byTip.has(tip)) ? [...tips].map((tip) => byTip.get(tip)).filter((t) => !regionTiles || regionTiles.has(t.offset)).sort((x, y) => tileAt.get(x.tip) - tileAt.get(y.tip)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes })) : null;
      const boxTiles = given || sure ? [] : known || await listed(pieceReads);
      const deepest = Math.max(...boxTiles.map((t) => t.zoom));
      // quick "deepest": the deepest tiles' alone, the quickest first answer (what's
      // small and near: the paths, shops and houses), before the tiles above them.
      const inBox = (quick === "deepest" ? boxTiles.filter((t) => t.zoom === deepest) : boxTiles).filter((t) => !tips || tips.has(t.tip));
      const skipOf = (t) => (quick && t.zoom < deepest ? ROUTES : 0) | (onlyThemes === null ? 0 : ~onlyThemes);
      // A big box's by-kind copy, where the sidecar has one the query can read, if
      // reading it is cheaper than the tiles (choose).
      // (besides: the tiles for what the by-kind copy hasn't, as with it, but not the copy:
      // biggest reads it its own way.)
      const kindsCopy = !!given || besides || copyMay && inBox.length >= kindTiles;
      const chosen = [...pieceReads]; // (what choosing read, and the pieces)
      // (A filter of alternatives, filter.anyOf: each by the copy or the tiles, whichever
      // reads less for it, not all by one. Ski areas in BC: winter_sports by the copy,
      // 44 kB not the tiles' 9.8 MB; site=piste, not a kind of the copy's, by the tiles,
      // 0.6 MB not the copy's 8 MB. #383.)
      const parts = !given && !besides && !sure && kindsCopy && choosing && filter.anyOf?.length > 1 ? filter.anyOf : null;
      // (The themes the copy holds for a filter: its own, and those it holds some of for
      // the filter's every kind key, #752. Read only where it's read: its index.)
      const kindBits = (f) => (kindsCopy ? coverBits(f) : KINDS_BITS);
      const each = parts ? await Promise.all(parts.map(async (p) => choose(inBox, within, p, skipOf, await kindBits(p), quick, chosen, byCoarse))) : null;
      const chose = given || besides || sure ? { copy: true } : each ? { copy: each.some((c) => c.copy), parts: each.map((c) => c.copy), costs: each.map((c) => c.costs) }
        : !kindsCopy ? null : !choosing ? { copy: true } : await choose(inBox, within, filter, skipOf, await kindBits(filter), quick, chosen, byCoarse);
      const tiles = inBox;
      const stats = { themes: 0, tiles: tiles.length, extraTiles: 0, bytes: 0, downloaded: 0, requests: 0, reads: chosen, incompleteRelations: 0, outsideRelations: 0 };
      // bytes, downloaded, requests: from reads (the part read here since the last count).
      let counted = 0;
      const tally = () => {
        for (; counted < stats.reads.length; counted++) {
          const [, n, net, req = 1] = stats.reads[counted];
          stats.bytes += n;
          if (net) { stats.downloaded += n; stats.requests += req; }
        }
      };
      let done = 0, progressTotal = tiles.length;
      const progress = () => onProgress?.({ phase: "tiles", done, total: progressTotal, bytes: stats.bytes, downloaded: stats.downloaded });
      progress();
      // A big box: the by-kind copy, where the sidecar has one, for its themes, and the
      // tiles for the others (a road that's a park, say: their heads or columns say where).
      const byKind = kindsCopy && chose.copy;
      // What the copy reads, and the tiles: the parts each was chosen for (else the whole
      // filter, by one). The tiles read, for the copy's, only the themes it leaves out.
      const anyOf = (fs) => (fs.length === 1 ? fs[0] : Object.assign((...a) => fs.some((f) => f(...a)), { keys: fs.every((f) => Array.isArray(f.keys)) ? [...new Set(fs.flatMap((f) => f.keys))] : undefined, anyOf: fs }));
      const mixed = each && each.some((c) => c.copy) && each.some((c) => !c.copy);
      const copyF = mixed ? anyOf(parts.filter((_, i) => each[i].copy)) : byKind ? filter : null;
      const tileF = mixed ? anyOf(parts.filter((_, i) => !each[i].copy)) : byKind ? null : filter;
      const passes = [...(copyF ? [[copyF, await kindBits(copyF)]] : []), ...(tileF ? [[tileF, 0]] : [])];
      let kindDone = 0, kindTotal = 0, tileDone = 0;
      const report = () => { tally(); done = kindDone + tileDone; progressTotal = kindTotal + tiles.length; progress(); };
      const copyProgress = (d, n) => { kindDone = d; kindTotal = n; report(); };
      const fromCopy = byKind && !besides ? fromKinds(within, copyF, stats.reads, copyProgress, plan, given) : null;
      fromCopy?.catch(() => {});
      if (chose) stats.chose = chose;
      if (byKind) stats.kinds = true;
      // The tiles. A big box: the head columns, where the sidecar has them, say what each
      // tile needs. (Only for the tiles whose heads aren't read already: a head, once
      // read, answers every query, a column only its key's.)
      const unread = tiles.filter((t) => !cache.has(`${t.tip}h`));
      const fromColumns = index.columns && !everything && !names && unread.length >= columns
        ? await Promise.all(passes.map(([f, skip]) => needsFromColumns(unread, f, stats.reads, skip, plan))) : null;
      report();
      // In the tiles' order, not the order their reads finish: the same query, the
      // same answer (a layer's first 500 loose ends, js/map/core/data.js, #277).
      const fromTiles = new Array(tiles.length);
      let next = 0, planned = 0;
      const byTheme = {}; // (plan: its bytes by theme, poi's pieces as poi)
      // Tiles read at once: a tile's reads are small, and the file's host (HTTP/2)
      // takes many at a time, so a box's tiles needn't wait in rounds.
      await Promise.all(Array.from({ length: Math.min(TILES_AT_ONCE, tiles.length) }, async () => {
        while (next < tiles.length) {
          const at = next++;
          const t = tiles[at];
          signal?.throwIfAborted();
          const got = await Promise.all(passes.map(([f, skip], i) => loadFor(t.tip, f, everything, stats.reads, bbox, skipOf(t) | skip, quick || !wantShapes || byPoints ? true : linked ? "lineal" : false, fromColumns?.[i].get(t.tip) ?? null, plan, within, byCoarse)));
          const records = got.length === 1 ? got[0].records : got.flatMap((g) => g.records);
          const need = got.reduce((n, g) => n | (g.need ?? ~0), 0), bytes = got.reduce((n, g) => n + (g.bytes || 0), 0);
          const bigs = got.map((g) => g.big).filter(Boolean);
          const big = bigs.length < 2 ? bigs[0] || null : new Map(bigs.flatMap((m) => [...m]));
          planned += bytes;
          if (plan && need) {
            const u = byTip.get(t.tip);
            const us = unitsOf(u);
            for (let k = 0; k < unitCount(us); k++) { const bit = unitBit(us, k); if (wantUnit(u, us, k, need, within)) { const th = THEMES[bit >= 1 << PIECE ? 0 : Math.log2(bit)]; byTheme[th] = (byTheme[th] || 0) + unitBytes(us, k); } }
          }
          stats.themes |= need;
          fromTiles[at] = { records, big };
          tileDone++;
          report();
        }
      }));
      if (plan) { const copy = fromCopy ? await fromCopy : 0; tally(); return { bytes: planned + copy, themes: byTheme, stats: { ...stats, copyBytes: copy } }; }
      const loaded = [...(fromCopy ? await fromCopy : []), ...fromTiles];
      tally();
      const seen = new Set();
      const rels = []; // (#646: [feature, record] of relations whose shapes their members make)
      const out = [];
      const shapes = []; // [feature, the record, its huge shapes] to read
      const coarseOnes = []; // [feature, the record, its coarse outline] (byCoarse)
      // (linked: the relations named as parents by what's kept in the box, and by those.)
      const lineal = (r) => r.t === "r" && LINEAL.has(tagOf(r, "type"));
      const keys = filter.keys || null;
      let named = null;
      if (linked) {
        named = new Set();
        const rels = new Map();
        for (const { records } of loaded) {
          for (const r of records) {
            const box = r.b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]);
            if (!box || !within(box) || !filter(tagsFor(r, keys), TYPES[r.t], r.id)) continue;
            if (r.t === "r") rels.set(r.id, r);
            if (!lineal(r)) for (const id of r.pa || []) named.add(id);
          }
        }
        for (let more = true; more;) {
          more = false;
          for (const id of [...named]) for (const p of rels.get(id)?.pa || []) if (!named.has(p)) { named.add(p); more = true; }
        }
        stats.unlinked = 0;
      }
      for (const { records, big } of loaded) {
        for (const r of records) {
          // (Its box first: a small box's tiles hold many more than it.)
          const box = r.b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]); // (none: an empty shape)
          if (!box || !within(box)) continue;
          const type = TYPES[r.t];
          const key = r.id * 4 + (r.t === "n" ? 0 : r.t === "w" ? 1 : 2);
          if (seen.has(key)) continue;
          if (!filter(tagsFor(r, keys), type, r.id)) continue;
          if (named && lineal(r) && !named.has(r.id)) { stats.unlinked++; continue; }
          seen.add(key);
          const properties = tagsApart ? { "@type": type, "@id": r.id } : { ...r.tags, "@type": type, "@id": r.id };
          if (r.b) properties["@bbox"] = r.b;
          // A relation's members, [type, id, role] each, if asked for (the SQL page's pois.members).
          if (wantMembers && r.m) properties["@members"] = r.m;
          // Its parent relations' IDs, and a network way's junctions ([index, node ID] each, #646).
          if (r.pa) properties["@parents"] = r.pa;
          if (r.j) properties["@junctions"] = r.j;
          // (A record's tl, pt, wz, ca and cl, of a build with the basemap's IDs before #608,
          // aren't read: the map no longer draws from the basemap's tiles, #905.)
          const f = tagsApart ? new Row(`${type}/${r.id}`, properties, r) : { type: "Feature", id: `${type}/${r.id}`, properties, geometry: null };
          const huge = big?.size ? big.get(r.t + r.id) : undefined;
          // Its own point ("@point"), where its shape may be one read for it after: its huge
          // shapes', or its members' (#646, those in the tiles read, so near the box). Its
          // point is then the same with its shape or without (the SQL page's lon and lat):
          // its outline's label point, else the build's.
          let assembled = r.t === "r" && r.m && !r.g && !r.o && !huge && wantShapes && !quick;
          if ((huge || assembled) && (r.o || r.p || r.b)) properties["@point"] = !r.g && r.o && !huge?.some((b) => b.kind === "o") ? labelPoint(r.o) : r.p || [(r.b[0] + r.b[2]) / 2, (r.b[1] + r.b[3]) / 2];
          // (points: a feature whose point is outside the box isn't wanted, #779: not its huge
          // shapes, nor its members' read for its shape. Its outline or point, as without. The box
          // asked for, not cut to a region's: a river that reaches in, its point outside, has one.)
          const away = byPoints && properties["@point"] && !asked([properties["@point"][0], properties["@point"][1], properties["@point"][0], properties["@point"][1]]);
          if (away) { assembled = false; stats.away = (stats.away || 0) + 1; }
          if (huge && quick) { seen.delete(key); continue; } // (for the full answer)
          // (A huge shape a region's cut left out, its coarse outline missing the cut's box:
          // that outline, which is all there is.)
          if (huge && !huge.length && huge.c && wantShapes && !byPoints) {
            coarseOnes.push([f, r, huge.c, null]);
            f.properties["@coarse"] = COARSE?.metres ?? 0;
            f.properties["@cut"] = 1; // (no shape to read: js/map/core/coarse.js)
          } else
          if (huge && (!wantShapes || away)) setShape(f, null, r.o, r.p);
          else if (huge && byCoarse && huge.c && (tagOf(r, "@size") !== undefined || tagOf(r, "@length") !== undefined)) {
            // (Its coarse outline now, the shape when shapesFor asks: #905. One the build measured:
            // an area's "@size" or a line's "@length", #948; else the outline would be read only
            // to be put aside for the shape, which its size or length is measured from.)
            coarseOnes.push([f, r, huge.c, huge]);
            deferred.set(f, { r, huge });
            f.properties["@coarse"] = COARSE.metres;
          } else if (huge && later) { setShape(f, null, r.o, r.p); deferred.set(f, { r, huge }); f.properties["@later"] = 1; }
          else if (huge) shapes.push([f, r, huge]);
          else setShape(f, r.g, r.o, r.p);
          if (assembled && later) { deferred.set(f, { r, tiles: sure ? null : tiles, listed }); f.properties["@later"] = 1; }
          else if (assembled) rels.push([f, r]);
          out.push(f);
        }
      }
      // (Those whose coarse outline doesn't reach the box, widened by its error: not kept,
      // nor their shapes read, #955. Not a lookup of given tiles': a relation by its id.)
      const far = new Set();
      if (!tips) {
        const wide = COARSE && bbox ? widened(bbox, COARSE.metres) : null;
        const test = [...shapes.filter(([, r, huge]) => mayMiss(huge.c, r.b, bbox)).map(([f, , huge]) => [f, huge.c]), ...coarseOnes.filter(([, r, c]) => mayMiss(c, r.b, bbox)).map(([f, , c]) => [f, c])];
        const bigOf = await loadBigs(test.map(([, c]) => c), stats.reads, MAX_REQUESTS);
        for (const [f, c] of test) if (!reaches(await bigOf(c, stats.reads), wide)) far.add(f);
        if (far.size) {
          stats.far = far.size;
          for (const list of [shapes, coarseOnes]) keepOnly(list, ([f]) => !far.has(f));
          keepOnly(out, (f) => !far.has(f));
        }
      }
      // Huge shapes, for the features that matched (or their coarse outlines).
      const bigOf = await loadBigs([...shapes.flatMap(([, , huge]) => huge), ...coarseOnes.map(([, , c]) => c)], stats.reads, MAX_REQUESTS);
      // (An area's, or a line's with its length the build's, "@length", #948: else its shape's.)
      for (const [f, r, c, huge] of coarseOnes) {
        const g = await bigOf(c, stats.reads);
        if (/Polygon$/.test(g?.type || "") || tagOf(r, "@length") !== undefined || !huge) setShape(f, g, r.o, r.p);
        else { deferred.delete(f); delete f.properties["@coarse"]; shapes.push([f, r, huge]); }
      }
      let k = 0;
      await Promise.all(Array.from({ length: Math.min(6, shapes.length) }, async () => {
        while (k < shapes.length) {
          const [f, r, huge] = shapes[k++];
          signal?.throwIfAborted();
          const got = { g: r.g, o: r.o };
          for (const b of huge) got[b.kind] = await bigOf(b, stats.reads);
          tally();
          setShape(f, got.g, got.o, r.p);
        }
      }));
      // (Their members are in the box's tiles: listed now, if they weren't.)
      const inTiles = rels.length && sure ? await listed(stats.reads) : tiles;
      if (rels.length && inTiles.length) {
        await assemble(rels, inTiles, stats.reads, signal);
        stats.assembled = rels.length;
        tally();
      }
      return { type: "FeatureCollection", features: out, stats };
    },
  };
}
