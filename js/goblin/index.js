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
import { decodeTile } from "./codec.js";
import { THEMES, PIECE, pieceBit, pieceBits, themesFor } from "./themes.js";
import { needFromColumns, BIG, decodeBlock } from "./columns.js";
import { decodeRoot } from "./kindsroot.js";
import { bucketOf, readSums } from "./kindssums.js";
import { KINDS_BITS, kindsFor, kindKeysFor, coveredBy, spansKeys } from "./kinds.js";
import { decodeTiles, decodePiece, pieceBox, blockBox } from "./tilesbin.js";
import { headOf } from "./heads.js";
import { partsOf, partAt, partIndex } from "./parts.js";
import { reaches, widened } from "./reach.js";
import { decodeList } from "./kindlist.js";

const TYPES = { n: "node", w: "way", r: "relation" };
const TILES_AT_ONCE = 32;
const COLUMN_TILES = 0;
const KIND_TILES = 0;
const ROUTES = 1 << THEMES.indexOf("routes");
// Relations that are lines made of their members (query's linked).
const LINEAL = new Set(["route", "route_master", "waterway", "superroute"]);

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

// The one format read (#785): goblin-rs themed's, goblin-14: themed packs, codec.js version
// 11, themes in blocks each with its box (t.blocks, #724). Older builds don't open.
const FORMATS = ["goblin-14", "goblin-15", "goblin-16", "goblin-17"]; // (15: every part of a tile has a box, #1364; 16: the tag indexes, #877; 17: poi in blocks by where, #1390)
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
// An area's size in square metres, near enough to leave out the small ones (query's minArea, #1242).
const RAD = Math.PI / 180;
function areaOf(g) {
  const ring = (l) => { let a = 0; for (let i = 1; i < l.length; i++) a += l[i - 1][0] * l[i][1] - l[i][0] * l[i - 1][1]; return Math.abs(a / 2); };
  const one = (rings) => rings.reduce((n, l, i) => (i ? n - ring(l) : ring(l)), 0) * (6371008.8 * RAD) ** 2 * Math.cos((rings[0]?.[0]?.[1] ?? 0) * RAD);
  return g.type === "Polygon" ? one(g.coordinates) : g.coordinates.reduce((n, p) => n + one(p), 0);
}

// A feature's geometry: its kept shape, else its coarse outline, else its label point.
// A tile's part's numbers (unitsOf): start, bytes, theme bit, theme, block (-1 none), its box
// (NaN, none). And a box of them, into an array used again (the tests keep none).
const U = 9, BOX = [0, 0, 0, 0];
const boxAt = (us, at, out) => { out[0] = us[at]; out[1] = us[at + 1]; out[2] = us[at + 2]; out[3] = us[at + 3]; return out; };
function setShape(f, g, o, p) {
  f.geometry = g || o || { type: "Point", coordinates: p };
}

// At most this many of the map data's requests at once; the rest wait their turn. (3,491 at
// once, and Chrome refused 2,116 of them, net::ERR_INSUFFICIENT_RESOURCES; most queries make
// fewer than this.)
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
export async function openGoblin(base, { fetch: fetchFn = globalThis.fetch, cacheSize = 1024, bust = false, columns = COLUMN_TILES, kinds: kindTiles = KIND_TILES, longList = LONG_LIST, longDirectory = LONG_DIRECTORY, choose: choosing = true, tilePieces = true } = {}) {
  const res = await fetchFn(`${base}/index.json`);
  if (!res.ok) throw new Error(`goblin: ${base}/index.json: HTTP ${res.status}`);
  const index = await res.json();
  // (Its tiles in a file of their own, tiles.bin, where it's small: #329, js/goblin/tilesbin.js;
  // or, where it has them, in pieces, each read when a box first needs it: #506, tileList.)
  const pieced = tilePieces && index.tiles?.pieces ? index.tiles.pieces : null;
  if (index.tiles && !Array.isArray(index.tiles) && !pieced) {
    const r = await fetchFn(`${base}/${index.tiles.file}`);
    if (!r.ok) throw new Error(`goblin: ${base}/${index.tiles.file}: HTTP ${r.status}`);
    index.tiles = decodeTiles(await unpack(new Uint8Array(await r.arrayBuffer())));
  }
  if (!FORMATS.includes(index.format)) throw new Error(`goblin: ${base} is ${index.format || "goblin-0"}: this reader opens ${FORMATS.join(" and ")} only (a build since 2026-12-21d, #785)`);
  // The tiles known (all of them, but for the pieces not read yet), and each one's place
  // in the list (the head columns', below).
  const byTip = new Map(), tileAt = new Map();
  const know = (list) => { for (const t of list) { byTip.set(t.tip, t); tileAt.set(t.tip, t.at); } };
  if (!pieced) know(index.tiles.map((t, i) => Object.assign(t, { at: i })));
  const cache = new Map(); // key -> promise
  // A query's features with coarse outlines (query's coarseShapes): { r (its record), huge
  // (its huge shapes) }, for shapesFor.
  const deferred = new WeakMap();
  // At most cacheSize entries: the least lately used go first.
  const trim = () => { while (cache.size > cacheSize) cache.delete(cache.keys().next().value); };
  const cached = (key, make) => {
    let p = cache.get(key);
    if (p) { cache.delete(key); cache.set(key, p); return p; }
    p = make();
    cache.set(key, p);
    p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
    trim();
    return p;
  };
  // A query's filter, as decodeTile's keep (a record's shape made only if kept, #344), and
  // its number, for the records it kept from a chunk, cached apart from the chunk's bytes.
  const keeps = new WeakMap();
  let filters = 0;
  const keepOf = (filter) => {
    let k = keeps.get(filter);
    if (!k) keeps.set(filter, (k = { id: ++filters, keep: (tags, t, id) => filter(tags, TYPES[t], id) }));
    return k;
  };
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
      // (None known before it: a visit that read no tile yet, only the by-kind copy, its huge
      // shapes in the tile pack.)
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
  // (A piece, decompressed: zstd, unpack.js, #845.)
  const readDict = async (id) => {
    const r = await fetchFn(`${base}/dicts/${id}.zdict`);
    if (!r.ok) throw new Error(`goblin: dictionary ${id}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const unpackBytes = (bytes) => unpack(bytes, readDict);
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
      return { head: headOf(new TextDecoder().decode(await unpackBytes(bytes))) };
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
    const put = (n, bit, i, j, q = null) => { if (n > 0) out.push(at, n, bit, i, j, ...(q ? blockBox(t.bbox, q) : [NaN, NaN, NaN, NaN])); at += n; };
    t.chunks.forEach((n, i) => {
      if (i === 0 && t.pieces) t.pieces.forEach((m, j) => put(m, pieceBit(t, j), 0, j, t.pieceBoxes?.[j]));
      // (A theme in blocks, #724: each its own unit, with its box, read if it meets the query's.)
      // (A routes block has its points' box after it: the SQL page's.)
      else if (i && t.blocks?.[i]?.length) t.blocks[i].forEach(([m, ...q], j) => put(m, 1 << i, i, j, q.slice(0, 4)));
      else put(n, 1 << i, i, -1);
    });
    return Float64Array.from(out);
  })());
  // A tile's parts, by number: how many, and each one's cache key, start, bytes, theme bit.
  const unitCount = (us) => us.length / U;
  const unitKey = (t, us, k) => { const i = us[k * U + 3], j = us[k * U + 4], bit = us[k * U + 2]; return bit >= 1 << PIECE ? `${t.tip}:0.${j}` : j >= 0 ? `${t.tip}:${i}b${j}` : `${t.tip}:${i}`; };
  const unitAt = (us, k) => us[k * U], unitBytes = (us, k) => us[k * U + 1], unitBit = (us, k) => us[k * U + 2];
  // What reading a tile's themes takes (as loadThemes, without what's between them). inBox:
  // whether a box meets the query's (its blocks' that don't, not read: #724); null, all.
  const inUnit = (us, k, inBox) => !inBox || Number.isNaN(us[k * U + 5]) || inBox(boxAt(us, k * U + 5, BOX));
  // (Whether a tile's part k is asked for: its theme bit in need, poi's own only by its pieces', and in the box.)
  const wantUnit = (t, us, k, need, inBox) => !!(need & unitBit(us, k)) && !(t.pieces && unitBit(us, k) === 1) && inUnit(us, k, inBox);
  const themeBytes = (t, need, inBox = null) => { const us = unitsOf(t); let n = 0; for (let k = 0; k < unitCount(us); k++) if (wantUnit(t, us, k, need, inBox)) n += unitBytes(us, k); return n; };
  const loadThemes = async (t, need, reads, filter, inBox = null) => {
    const us = unitsOf(t), count = unitCount(us);
    const made = new Array(count), key = (k) => (made[k] ??= unitKey(t, us, k)); // (a part's key, made when used)
    const idx = Array.from({ length: count }, (_, k) => k);
    const { id: fid, keep } = keepOf(filter);
    // (A chunk's records this filter keeps, from its bytes.)
    const keptFrom = (key, bytes) => cached(`${key}|f${fid}`, async () => decodeTile(await bytes, keep));
    // (A poi piece is asked for by its bit; poi's own says nothing, without one.)
    const want = idx.map((k) => wantUnit(t, us, k, need, inBox));
    const parts = idx.map((i) => (want[i] ? cache.get(key(i)) : null));
    idx.forEach((i) => want[i] && parts[i] && reads.push([`${base}|${key(i)}`, unitBytes(us, i), false]));
    // To read: those asked for and not read yet. And for a tile with a piece read
    // already (a second query that wants its poi), all the rest of its poi, as the next
    // queries will likely want more of it: in spans, over the few bytes read before. (goblin-17:
    // of those in the box; the rest are elsewhere.)
    const isPiece = (i) => unitBit(us, i) >= 1 << PIECE;
    const fetch = idx.map((i) => want[i] && !parts[i]);
    const rest = t.pieces && fetch.some((f, i) => f && isPiece(i)) && idx.some((i) => isPiece(i) && cache.has(key(i)));
    if (rest) idx.forEach((i) => { if (isPiece(i) && !cache.has(key(i)) && (!t.pieceAreas || inUnit(us, i, inBox))) fetch[i] = true; });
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
        const p = cached(k, async () => unpackBytes((await read).bytes.subarray(from, from + n)));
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
      return decodeTile(await unpackBytes(bytes))[0].g;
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
      hold(s, cached(`b${s.start}`, async () => decodeTile(await unpackBytes((await read).bytes.subarray(from, from + s.length)))[0].g));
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
  const allOf = (t) => [7, t.chunks.reduce((m, c, i) => (c ? m | (1 << i) : m), 0) | pieceBits(t)];
  // (Kept apart from the cache: it's every column's directory, ~0.7 MB.)
  let colDir = null;
  // (columns.json, as builds before #552 wrote it. In pieces, where index.json says them: their root alone, the pieces read as
  // asked for, piecesFor. blocks then has only the pieces' read.)
  const colIndex = () => (colDir ||= (async () => {
    const pieced = index.columns.pieces?.columns;
    if (pieced) {
      let at = 0;
      const root = pieced.root.map(([key, tile, first, offset, length]) => { const r = { key, tile, first, offset, at, length, rows: null }; at += length; return r; });
      return { parts: partsOf(pieced.parts, "columns"), blocks: [], root, file: pieced.file };
    }
    const file = index.columns.index;
    const r = await fetchFn(`${base}/${file}${bustQ()}`);
    if (!r.ok) throw new Error(`goblin: ${file}: HTTP ${r.status}`);
    const { parts: written, blocks } = await r.json();
    const parts = partsOf(written, "columns");
    // ([key, tile, length], or [tile, length] for the key before's: goblin-rs columns.)
    let key = null, offset = 0;
    return { parts, blocks: blocks.map((row) => {
      if (row.length === 3) key = row[0];
      const [tile, length] = row.slice(-2);
      const b = [key, tile, offset, length];
      offset += length;
      return b;
    }) };
  })().catch((err) => { colDir = null; throw err; }));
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
  const piecesFor = async (dir, wanted, reads) => {
    if (!dir.root) return;
    const want = [...new Set(wanted.map(([key, at]) => lastBefore(dir.root, (r) => [r.key, r.tile], key, at)))].sort((a, b) => a - b);
    const unread = want.filter((i) => !dir.root[i].got);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      const p = (k) => dir.root[unread[k]];
      while (b + 1 < unread.length && p(b + 1).at - (p(b).at + p(b).length) <= GAP) b++;
      const start = p(a).at, length = p(b).at + p(b).length - start;
      const read = [`${base}|cdir ${start}`, length, true];
      reads.push(read);
      const got = rangeOf("columns pieces", dir.file, start, length).then((x) => { if (x.fromCache) read[2] = false; return x.bytes; });
      for (let k = a; k <= b; k++) {
        const piece = p(k);
        piece.got = got.then(async (bytes) => {
          const raw = await unpackBytes(bytes.subarray(piece.at - start, piece.at - start + piece.length));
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
  const loadBlocks = async (wanted, reads) => {
    const { blocks, parts: files } = await colIndex();
    const fileOf = (i) => partAt(files, blocks[i][2]);
    const list = [...new Set(wanted)].sort((a, b) => a - b);
    const out = new Map();
    for (let a = 0; a < list.length; a++) {
      let b = a;
      const isCached = (i) => cache.has(`c${list[i]}`);
      if (isCached(a)) { reads.push([`${base}|c${list[a]}`, blocks[list[a]][3], false]); out.set(list[a], cache.get(`c${list[a]}`)); continue; }
      const file = fileOf(list[a]);
      // (Neighbours at most GAP apart: the blocks between read too, not kept.)
      while (b + 1 < list.length && !isCached(b + 1) && fileOf(list[b + 1]) === file && blocks[list[b + 1]][2] - (blocks[list[b]][2] + blocks[list[b]][3]) <= GAP) b++;
      const start = blocks[list[a]][2], end = blocks[list[b]][2] + blocks[list[b]][3];
      const got = rangeOf("columns", file.file, start - file.start, end - start);
      const run = [];
      got.then(({ fromCache }) => { if (fromCache) for (const x of run) x[2] = false; }, () => {});
      const r = got.then(({ bytes }) => bytes);
      for (let i = a; i <= b; i++) {
        const [, , at, length] = blocks[list[i]];
        const read = [`${base}|c${list[i]}`, length, true, i === a ? 1 : 0];
        run.push(read);
        reads.push(read);
        out.set(list[i], cached(`c${list[i]}`, async () => {
          const bytes = await unpackBytes((await r).subarray(at - start, at - start + length));
          const m = new Map();
          for (const [k, tile, entries] of decodeBlock(bytes)) {
            if (!m.has(k)) m.set(k, new Map());
            m.get(k).set(tile, entries);
          }
          return m;
        }));
      }
      a = b;
    }
    for (const [i, p] of out) out.set(i, await p);
    return out;
  };
  // A key's entries for the tiles, read: tile -> entries ([] for none of the key).
  const loadColumn = async (key, tiles, reads) => {
    const dir = await colIndex();
    const at = tiles.map((t) => tileAt.get(t.tip));
    await piecesFor(dir, at.map((i) => [key, i]), reads);
    const got = await loadBlocks(at.map((i) => blockOf(dir, key, i)), reads);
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
    // (A key heads never keep the values of, as brand: its column says only where it's
    // found, true and null. Read all the same: a brand's tiles' themes, not all of them.)
    const load = (keys) => Promise.all(keys.map(async (k) => columns.set(k, await loadColumn(k, tiles, reads))));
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
    const { parts, refs, kinds = null, keys = null, covers = {}, file: piecesFile, ends, lengths, split = null, count = 0 } = root ? decodeRoot(await unpack(new Uint8Array(await r.arrayBuffer()))) : await r.json();
    if (!root) return { files: partsOf(parts, "kinds"), refs, kinds, keys, covers };
    const laid = (lengths) => { let at = 0; return lengths.map((length) => { const p = { at, length, got: null }; at += length; return p; }); };
    // (Split, #1512/#1517: the kinds' names, `every` a piece, and where the top refs' first and
    // last names are among them, in order: which pieces a key's names are in.)
    // (Which names are where: each piece's first, #1549, or, before, the top refs' first and last.)
    const every = Math.max(1, split?.every || 1);
    const anchors = !split ? null : ends ? refs.flatMap((r, i) => [[ends[i][0], r[8][0]], [ends[i][1], r[8][1]]]).sort((x, y) => x[1] - y[1]) : (split.firsts || []).map((f, i) => [f, i * every]);
    const names = split && { file: split.names, every, count, pieces: laid(split.nameLengths), anchors };
    // (And, version 2, #1549, the summaries by key, all they have: for a filter of no kind's tag.)
    const sums = split?.version >= 2 && { file: split.sums, pieces: laid([...split.bucketLengths, split.restLength]), parsed: [] };
    return { files: partsOf(parts, "kinds"), refs, keys, covers, piecesFile, ends, pieces: laid(lengths), names, sums };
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
  // (Without ends, #1549: those whose names meet the pieces of names its keys' are in. More,
  // maybe, than by ends: the names read then say which.)
  const keyPlaces = (dir, keys) => [...keys].map((k) => namePieces(dir.names, [`${k}=`, `${k}>`])).filter((l) => l.length).map((l) => [l[0] * dir.names.every, (l.at(-1) + 1) * dir.names.every - 1]);
  const pickPieces = (dir, within, keys) => {
    const spans = keys && !dir.ends && dir.names ? keyPlaces(dir, keys) : null;
    const has = (i) => !keys || (spans ? spans.some(([lo, hi]) => dir.refs[i][8][0] <= hi && dir.refs[i][8][1] >= lo) : spansKeys(dir.ends[i], keys));
    return dir.refs.map((r, i) => i).filter((i) => within(dir.refs[i][0]) && has(i));
  };
  // Split: the pieces of names a key's kinds are in (tools/sql-rs kinds.rs name_pieces'): from the
  // top refs' names whose places are known, the last at or before key=, to the first after key>.
  const namePieces = (names, [from, to]) => {
    const { anchors, every, count, pieces } = names;
    const upTo = (v) => { let a = 0, b = anchors.length; while (a < b) { const m = (a + b) >> 1; if (anchors[m][0] <= v) a = m + 1; else b = m; } return a; };
    const a = upTo(from), b = upTo(to);
    const lo = a === 0 ? 0 : anchors[a - 1][1];
    const hi = Math.max(lo, b < anchors.length ? anchors[b][1] - 1 : Math.max(1, count) - 1);
    const out = [];
    for (let i = Math.floor(lo / every); i <= Math.min(Math.floor(hi / every), pieces.length - 1); i++) out.push(i);
    return out;
  };
  // Split, and the keys a query reads known: its names' pieces, those read of them kept. (Else
  // the top refs' pieces, names and summaries together.)
  const splitFor = (dir, filter, keys) => (dir.names && keys ? [...new Set(nameSpans(filter, keys).flatMap((span) => namePieces(dir.names, span)))].sort((x, y) => x - y) : null);
  // The names a filter's kinds may be among, each [from, to]: of a key, those of the values it
  // requires (kindsFor's mayMatch has it match no other), else every value's. (Of a filter of
  // several, each's, of the keys it reads of them.)
  const nameSpans = (filter, keys) => {
    const parts = Array.isArray(filter.anyOf) ? filter.anyOf : [filter];
    const out = new Map();
    for (const part of parts) for (const k of keys) {
      if (Array.isArray(part.keys) && !part.keys.includes(k)) continue;
      const values = part.requires && Object.hasOwn(part.requires, k) ? part.requires[k] : null;
      for (const span of Array.isArray(values) ? values.map((v) => [`${k}=${v}`, `${k}=${v}`]) : [[`${k}=`, `${k}>`]]) out.set(span.join("\u0000"), span);
    }
    return [...out.values()];
  };
  // The bytes of them not read yet.
  const unreadPieces = async (within, filter) => {
    const dir = await copyIndex();
    if (!dir.pieces) return 0;
    const keys = kindKeysFor(filter, dir.keys), split = splitFor(dir, filter, keys);
    if (split) return split.reduce((n, i) => n + (dir.names.pieces[i].got ? 0 : dir.names.pieces[i].length), 0);
    if (dir.sums && !keys) return sumPieces(dir, filter).reduce((n, i) => n + (dir.sums.pieces[i].got ? 0 : dir.sums.pieces[i].length), 0);
    return pickPieces(dir, within, keys).reduce((n, i) => n + (dir.pieces[i].got ? 0 : dir.pieces[i].length), 0);
  };
  // Version 2's summaries (#1549): the keys a filter reads, as mightHave asks, and their
  // buckets' pieces and the rest's (last).
  const sumKeys = (filter) => [...new Set(Array.isArray(filter.keys) ? filter.keys.filter((k) => typeof k === "string") : [])];
  const sumPieces = (dir, filter) => {
    const keys = Array.isArray(filter.keys) ? sumKeys(filter) : [];
    if (!keys.length) return [];
    const n = dir.sums.pieces.length - 1;
    return [...new Set(keys.map((k) => bucketOf(k, n))), n].sort((a, b) => a - b);
  };
  // Pieces of a file laid out in `pieces` ({ at, length, got }), those of `list` not read yet read
  // now (neighbours, at most GAP apart, in one request, added to `reads`, as `tag`), each's got
  // what parse(its bytes, unpacked) makes.
  const readPieces = (what, file, pieces, list, reads, tag, parse) => {
    const unread = list.filter((i) => !pieces[i].got);
    for (let a = 0; a < unread.length; a++) {
      let b = a;
      const p = (k) => pieces[unread[k]];
      while (b + 1 < unread.length && p(b + 1).at - (p(b).at + p(b).length) <= GAP) b++;
      const start = p(a).at, length = p(b).at + p(b).length - start;
      const read = [`${base}|${tag} ${start}`, length, true];
      reads.push(read);
      const got = rangeOf(what, file, start, length).then((x) => { if (x.fromCache) read[2] = false; return x.bytes; });
      for (let k = a; k <= b; k++) {
        const piece = p(k);
        piece.got = got.then(async (bytes) => parse(await unpackBytes(bytes.subarray(piece.at - start, piece.at - start + piece.length))));
        piece.got.catch(() => { piece.got = null; });
      }
      a = b;
    }
    return Promise.all(list.map((i) => pieces[i].got));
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
    // Split: the names of its keys' pieces, not the top refs' pieces. (Their summaries aren't
    // read: a top ref's is null, so mightHave says it may; the refs under it have their own.)
    const split = splitFor(dir, filter, keys);
    if (split) {
      const { every, pieces } = dir.names;
      const got = await readPieces("kinds names", dir.names.file, pieces, split, reads, "knames", (b) => new TextDecoder().decode(b).split("\n"));
      let want = new Set();
      split.forEach((p, k) => {
        const set = kindsFor(filter, got[k], dir.keys);
        if (!set) want = null;
        else if (want) for (const j of set) want.add(p * every + j);
      });
      return { files: dir.files, refs: pick.map((i) => dir.refs[i]), want: want && [...want].sort((x, y) => x - y) };
    }
    // A filter of no kind's tag, version 2 (#1549): the top refs' summaries, of the keys it reads
    // and of the rest, from their buckets (none read: a filter of no keys, each may have it).
    if (dir.sums && !keys) {
      const list = sumPieces(dir, filter), n = dir.sums.pieces.length - 1;
      const got = list.length ? await readPieces("kinds sums", dir.sums.file, dir.sums.pieces, list, reads, "ksums", (b) => b) : [];
      list.forEach((p, k) => { dir.sums.parsed[p] ||= readSums(got[k], p === n); });
      const rest = list.length && dir.sums.parsed[n], known = new Set(sumKeys(filter));
      const summary = (i) => {
        const all = rest && rest.all.get(i);
        if (!all) return null;
        const own = {};
        for (const k of known) { const es = dir.sums.parsed[bucketOf(k, n)]?.get(k)?.get(i); if (es) own[k] = es; }
        return [all[0], all[1], own, [], rest.entries.get(i) || [], known];
      };
      return { files: dir.files, refs: pick.map((i) => { const r = [...dir.refs[i]]; r[3] = summary(i); return r; }), want: undefined };
    }
    const got = await readPieces("kinds pieces", dir.piecesFile, dir.pieces, pick, reads, "kroot", (b) => JSON.parse(new TextDecoder().decode(b)));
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
        out.set(key, cached(key, async () => decode(await unpackBytes((await got).bytes.subarray(at - start, at - start + n)))));
      }
      a = b;
    }
    return out;
  };
  // Whether what's under a ref of the copy might match: its summary, as head columns
  // ([types, themes, { key: entries }, [[keys, entries]](, rest)]: keys of the same entries
  // together; rest, where it's given, any other key's entries, else it has none of them).
  const mightHave = (summary, filter) => {
    // (None: a top ref's, where its pieces are split and its summary isn't read, #1517.)
    if (!summary) return true;
    // (known: of one from kinds.sums.bin, #1549, the keys it has read; of any other, it may.)
    const [types, themes, own, groups, rest = [], known = null] = summary;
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
      if (known && r.missing.some((k) => !known.has(k))) return true;
      for (const k of r.missing) keys.add(k);
    }
  };
  // (minArea, #1242: not those of small areas alone, [9], where the build has them apart, those
  // under its `split` square metres.)
  const notSmall = (minArea) => { const past = index.kinds?.split && minArea >= index.kinds.split; return (r) => !(past && r[9]); };
  // A query's records from the by-kind copy, in the boxes `within` takes: [{ records, big }]
  // (as loadFor's). Its kinds' refs that might have them, down to their blocks: a level's
  // pieces read together, and what each request reads followed as soon as it's read.
  // (plan: the bytes of its blocks it would read, not read.)
  // (A ref's at is from a base, a block's or a directory piece's: its own, if it has
  // them, else its list's. Here, from 0, and its bases the ones for the refs under it.)
  // (names: a ref's kinds, [first, last] of the copy's names, where it says.)
  // (After them, the most its rows' size (area(shape)'s most) and popularity can be, #856, #869: the SQL page's.)
  // (And a block's coarse twin, #1197, [at, bytes] from the block's base: [8] here, [at, bytes]
  // from 0, or none. A kind's twins are after its blocks.)
  const from = (list, [base, dirBase]) => list.map(([box, at, length, summary, level, big, b, d, names, , , twin, , small]) => { b ??= base; d ??= dirBase; return [box, (level ? d : b) + at, length, summary, level, big, [b, d], names ?? undefined, twin ? [b + twin[0], twin[1]] : null, small === 1]; });
  // A block's range to read: its coarse twin's (#1197), where it has one and coarse lines will do.
  const blockRange = (r, coarse) => (coarse && r[8] ? { key: `kc${r[1]}`, at: r[8][0], length: r[8][1] } : { key: `kb${r[1]}`, at: r[1], length: r[2] });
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
  // (coarse: a block's coarse twin where it has one, #1197: its lines coarse, their records with
  // "@length"; each block's { records, big, full }, full: the block itself, for shapesFor.)
  const fromKinds = async (within, filter, reads, progress, plan = false, coarse = false, minArea = 0) => {
    const wanted = notSmall(minArea);
    const { files, refs, want } = await copyRefs(within, filter, reads);
    let done = 0, total = 0, planned = 0;
    // refs -> [promise of [{ records, big }]], in their order, however their reads finish
    // (the same query, the same answer).
    const visit = (refs) => {
      refs = refs.filter((r) => named(r, want) && within(r[0]) && wanted(r) && mightHave(r[3], filter));
      const out = [];
      const blocks = refs.filter((r) => r[4] === 0);
      if (plan) for (const r of blocks) planned += blockRange(r, coarse).length;
      if (blocks.length && !plan) {
        total += blocks.length;
        progress(done, total);
        const got = kindReads(files, blocks.map((r) => blockRange(r, coarse)), (bytes) => bytes, reads);
        const { id: fid, keep } = keepOf(filter);
        out.push(Promise.all(blocks.map(async (r) => {
          const { key } = blockRange(r, coarse), [, at, length, , , list] = r;
          const records = await cached(`${key}|f${fid}`, async () => decodeTile(await got.get(key), keep));
          progress(++done, total);
          return { records, big: blockBigs(list), ...(key[1] === "c" && { full: { files, at, length } }) };
        })));
      }
      const dirs = refs.filter((r) => r[4] > 0);
      if (dirs.length) {
        const runs = [];
        const got = kindReads(files, dirs.map(([, at, length]) => ({ key: `kd${at}`, at, length })), decodeList, reads, runs);
        const baseOf = new Map(dirs.map((r) => [`kd${r[1]}`, r[6]]));
        for (const keys of runs) out.push((async () => (await Promise.all(visit((await Promise.all(keys.map(async (k) => from(await got.get(k), baseOf.get(k))))).flat()))).flat())());
      }
      return out;
    };
    const got = (await Promise.all(visit(from(refs, [0, 0])))).flat();
    return plan ? planned : got;
  };
  // What a query would read of a copy that isn't read yet: { bytes, requests }. Its
  // directory as far as it's read already; below a piece that isn't, nothing more is
  // counted (it's at least what's said). (Blocks read together as kindReads does.)
  const copyCost = async (within, filter, reads, coarse = false, minArea = 0) => {
    const { refs, want } = await copyRefs(within, filter, reads), wanted = notSmall(minArea);
    let bytes = 0, requests = 0;
    const blocks = [];
    const walk = async (list) => {
      for (const r of list) {
        if (!named(r, want) || !within(r[0]) || !wanted(r) || !mightHave(r[3], filter)) continue;
        const key = r[4] ? `kd${r[1]}` : blockRange(r, coarse).key;
        if (!r[4]) { if (!cache.has(key)) blocks.push(blockRange(r, coarse)); continue; }
        if (cache.has(key)) { const got = await cache.get(key).catch(() => null); if (got) { await walk(from(got, r[6])); continue; } }
        bytes += r[2];
        requests++;
      }
    };
    await walk(from(refs, [0, 0]));
    blocks.sort((a, b) => a.at - b.at);
    for (let i = 0; i < blocks.length; i++) {
      bytes += blocks[i].length;
      if (!i || blocks[i].at - (blocks[i - 1].at + blocks[i - 1].length) > GAP) requests++;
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
  const choose = async (tiles, within, filter, skipOf, inCopy, quick, reads, coarse = false, minArea = 0) => {
    const cost = (x) => x.bytes + x.requests * REQUEST;
    const needed = (async () => {
      const unread = tiles.filter((t) => !cache.has(`${t.tip}h`));
      const fromColumns = index.columns && unread.length >= columns ? await needsFromColumns(unread, filter, reads, 0, true) : null;
      return Promise.all(tiles.map(async (t) => (await loadFor(t.tip, filter, false, reads, null, skipOf(t), quick, fromColumns?.get(t.tip) ?? null, true, within, coarse)).need));
    })();
    needed.catch(() => {}); // (thrown where it's awaited)
    const directory = await unreadPieces(within, filter).catch(() => 0);
    const costOfCopy = () => copyCost(within, filter, reads, coarse, minArea).catch(() => null);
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
  const copySure = async (within, filter, reads) => {
    if (!pieced) return false;
    const unread = pieces.filter((p) => !p.tiles && (!inRegion || inRegion(p.box)) && within(p.box));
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
  // A region's cut of a build (#592, tools/furfle): only what its box needs
  // was kept, so only tiles that meet it are read, and a query's box is cut to it.
  // A place's cut: its outline's parts' boxes (region.boxes), and of the tiles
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
          const got = decodePiece(await unpackBytes(bytes.subarray(p.at - start, p.at - start + p.length)), !!pieced.parts);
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

  // The columns' directory, read now: a query over a big box needs it first.
  if (index.columns) colIndex().catch(() => {});
  if (hasKinds && kindTiles < Infinity) copyIndex().catch(() => {});

  return {
    // The whole shapes of these of a query's features that came as coarse outlines
    // (coarseShapes), read and set, in place. (Others: as they are.) { stats: { reads } }.
    async shapesFor(features, { signal } = {}) {
      const reads = [];
      const todo = features.map((f) => [f, deferred.get(f)]).filter(([, d]) => d);
      const bigOf = await loadBigs(todo.flatMap(([, d]) => d.huge || []), reads, MAX_REQUESTS);
      // (Lines from coarse twins, #1197: their blocks, each read once, its records by type and id.)
      const blocks = new Map();
      for (const [, d] of todo) if (d.full && !blocks.has(d.full.at)) blocks.set(d.full.at, d.full);
      const byFile = new Map();
      for (const b of blocks.values()) { if (!byFile.has(b.files)) byFile.set(b.files, []); byFile.get(b.files).push({ key: `kb${b.at}`, at: b.at, length: b.length }); }
      const got = new Map();
      for (const [files, list] of byFile) for (const [k, v] of kindReads(files, list, (bytes) => bytes, reads)) got.set(k, v);
      const recordsOf = (at) => cached(`kb${at}|all`, async () => new Map(decodeTile(await got.get(`kb${at}`)).map((r) => [r.t + r.id, r])));
      for (const [f, { r, huge, full }] of todo) {
        signal?.throwIfAborted();
        if (full) {
          const whole = (await recordsOf(full.at)).get(r.t + r.id);
          if (whole) setShape(f, whole.g, whole.o, whole.p ?? r.p);
        } else {
          const got = { g: r.g, o: r.o };
          for (const b of huge) got[b.kind] = await bigOf(b, reads);
          setShape(f, got.g, got.o, r.p);
        }
        delete f.properties["@coarse"];
        deferred.delete(f);
      }
      return { stats: { reads } };
    },
    // (popularity: "@pop" where the records carry theirs, #869: none to look up by area.)
    info: { ...index.source, goblin: base, ...(index.popularity && { popularity: index.popularity }), ...(COARSE && { coarse: COARSE.metres }), ...(index.kinds?.split && { split: index.kinds.split }), tileCount: pieced ? index.tiles.count : index.tiles.length, size: pieced ? pieced.bytes : index.tiles.reduce((n, t) => n + t.bytes, 0), ...(region && { region: index.region }) },
    extent,
    tilesFor,
    tileBytes,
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
    // shapes: false, a feature's huge shape isn't wanted (boundariesIn's, js/map/core/data.js): not read, its simplified outline or its point in its place (#537).
    // minArea: no area smaller than that, in square metres (#1242): those the build has in
    // blocks of their own (info.split) not read.
    // coarseShapes: a huge shape's coarse outline in its place, where the build wrote them
    // (#905: info.coarse, their error in metres): "@coarse" says so, and shapesFor reads
    // the shape whole. Areas only: a line's length is its whole shape's. (A map zoomed out: its countries without their every bay.)
    // linked: of the routes, route masters and waterways (lines made of their members), only
    // those something else kept in the box names as a parent, or a parent's parent (#779:
    // What's here's full answer, where the others are long routes passing through the box's
    // tiles, not near it; their huge shapes and members not read).
    // copy: false, not the by-kind copy (What's here's: thingsIn, js/map/core/data.js).
    async query({ bbox, boxes = null, filter, everything = false, names = null, quick = false, plan = false, shapes: wantShapes = true, coarseShapes = false, minArea = 0, copy: mayCopy = true, linked = false, onProgress, signal } = {}) {
      if (region) {
        const c = clipped(bbox, boxes);
        if (c) ({ bbox, boxes } = c);
        else {
          const stats = { themes: 0, tiles: 0, extraTiles: 0, bytes: 0, downloaded: 0, requests: 0, reads: [], incompleteRelations: 0, outsideRelations: 0, outsideRegion: true };
          return plan ? { bytes: 0, themes: {}, stats: { ...stats, copyBytes: 0 } } : { type: "FeatureCollection", features: [], stats };
        }
      }
      const within = boxes ? meetsAny(boxes) : (b) => intersects(b, bbox);
      // (coarseShapes: a huge shape's coarse outline, where the build has them (#905), not
      // the shape: "@coarse" its error in metres; shapesFor reads the shape.)
      const byCoarse = coarseShapes && !!COARSE && wantShapes && !quick;
      const pieceReads = []; // (the tiles' pieces it read, if any)
      const listed = async (reads) => (boxes ? (await tileList(within, reads)).map((t) => ({ tip: t.tip, zoom: t.zoom, bytes: t.bytes })) : await tilesFor(bbox, reads));
      // (Not for a filter of no keys, every kind's, #724: the copy can't narrow it, and only
      // choosing would read its index, 2.8 MB in a 400 m box of Waterloo.)
      const anyKind = Array.isArray(filter?.keys) && !filter.keys.length && !filter.anyOf;
      const copyMay = mayCopy && hasKinds && !everything && !names && !quick && !anyKind;
      // (sure: the copy, the box's tiles not even listed: #869, copySure.)
      const sure = copyMay && choosing && kindTiles === 0 && await copySure(within, filter, pieceReads);
      const boxTiles = sure ? [] : await listed(pieceReads);
      const deepest = Math.max(...boxTiles.map((t) => t.zoom));
      // quick "deepest": the deepest tiles' alone, the quickest first answer (what's
      // small and near: the paths, shops and houses), before the tiles above them.
      const inBox = quick === "deepest" ? boxTiles.filter((t) => t.zoom === deepest) : boxTiles;
      const skipOf = (t) => (quick && t.zoom < deepest ? ROUTES : 0);
      // A big box's by-kind copy, where the sidecar has one the query can read, if
      // reading it is cheaper than the tiles (choose).
      const kindsCopy = copyMay && inBox.length >= kindTiles;
      const chosen = [...pieceReads]; // (what choosing read, and the pieces)
      // (A filter of alternatives, filter.anyOf: each by the copy or the tiles, whichever
      // reads less for it, not all by one. Ski areas in BC: winter_sports by the copy,
      // 44 kB not the tiles' 9.8 MB; site=piste, not a kind of the copy's, by the tiles,
      // 0.6 MB not the copy's 8 MB. #383.)
      const parts = !sure && kindsCopy && choosing && filter.anyOf?.length > 1 ? filter.anyOf : null;
      // (The themes the copy holds for a filter: its own, and those it holds some of for
      // the filter's every kind key, #752. Read only where it's read: its index.)
      const kindBits = (f) => (kindsCopy ? coverBits(f) : KINDS_BITS);
      const each = parts ? await Promise.all(parts.map(async (p) => choose(inBox, within, p, skipOf, await kindBits(p), quick, chosen, byCoarse, minArea))) : null;
      const chose = sure ? { copy: true } : each ? { copy: each.some((c) => c.copy), parts: each.map((c) => c.copy), costs: each.map((c) => c.costs) }
        : !kindsCopy ? null : !choosing ? { copy: true } : await choose(inBox, within, filter, skipOf, await kindBits(filter), quick, chosen, byCoarse, minArea);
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
      const fromCopy = byKind ? fromKinds(within, copyF, stats.reads, copyProgress, plan, byCoarse, minArea) : null;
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
          const got = await Promise.all(passes.map(([f, skip], i) => loadFor(t.tip, f, everything, stats.reads, bbox, skipOf(t) | skip, quick || !wantShapes ? true : linked ? "lineal" : false, fromColumns?.[i].get(t.tip) ?? null, plan, within, byCoarse)));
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
      const out = [];
      const shapes = []; // [feature, the record, its huge shapes] to read
      const coarseOnes = []; // [feature, the record, its coarse outline] (byCoarse)
      // (linked: the relations named as parents by what's kept in the box, and by those.)
      const lineal = (r) => r.t === "r" && LINEAL.has(r.tags.type);
      let named = null;
      if (linked) {
        named = new Set();
        const rels = new Map();
        for (const { records } of loaded) {
          for (const r of records) {
            const box = r.b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]);
            if (!box || !within(box) || !filter(r.tags, TYPES[r.t], r.id)) continue;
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
      for (const { records, big, full } of loaded) {
        for (const r of records) {
          // (Its box first: a small box's tiles hold many more than it.)
          const box = r.b || (r.p && [r.p[0], r.p[1], r.p[0], r.p[1]]); // (none: an empty shape)
          if (!box || !within(box)) continue;
          const type = TYPES[r.t];
          const key = r.id * 4 + (r.t === "n" ? 0 : r.t === "w" ? 1 : 2);
          if (seen.has(key)) continue;
          if (!filter(r.tags, type, r.id)) continue;
          if (minArea && r.g && /Polygon$/.test(r.g.type) && (Number(r.tags["@size"]) || areaOf(r.g)) < minArea) continue;
          if (named && lineal(r) && !named.has(r.id)) { stats.unlinked++; continue; }
          seen.add(key);
          const properties = { ...r.tags, "@type": type, "@id": r.id };
          if (r.b) properties["@bbox"] = r.b;
          // (A record's tl, pt, wz, ca and cl, of a build with the basemap's IDs before #608,
          // aren't read: the map no longer draws from the basemap's tiles, #905.)
          const f = { type: "Feature", id: `${type}/${r.id}`, properties, geometry: null };
          const huge = big?.size ? big.get(r.t + r.id) : undefined;
          if (huge && quick) { seen.delete(key); continue; } // (for the full answer)
          // (A huge shape a region's cut left out, its coarse outline missing the cut's box:
          // that outline, which is all there is.)
          if (huge && !huge.length && huge.c && wantShapes) {
            coarseOnes.push([f, r, huge.c, null]);
            f.properties["@coarse"] = COARSE?.metres ?? 0;
            f.properties["@cut"] = 1; // (no shape to read: js/map/core/coarse.js)
          } else
          if (huge && !wantShapes) setShape(f, null, r.o, r.p);
          else if (huge && byCoarse && huge.c && measured(r.tags)) {
            // (Its coarse outline now, the shape when shapesFor asks: #905. One the build measured:
            // an area's "@size" or a line's "@length", #948; else the outline would be read only
            // to be put aside for the shape, which its size or length is measured from.)
            coarseOnes.push([f, r, huge.c, huge]);
            deferred.set(f, { r, huge });
            f.properties["@coarse"] = COARSE.metres;
          } else if (huge) shapes.push([f, r, huge]);
          else {
            setShape(f, r.g, r.o, r.p || (r.b && [(r.b[0] + r.b[2]) / 2, (r.b[1] + r.b[3]) / 2]));
            // (A line from a block's coarse twin, #1197: coarse, as a huge line's outline is, its
            // "@length" the build's; its shape, when shapesFor asks, its block's.)
            // (An area's the same, with its "@size", #1242.)
            if (full && ((r.tags["@length"] !== undefined && /LineString$/.test(r.g?.type || "")) || (r.tags["@size"] !== undefined && /Polygon$/.test(r.g?.type || "")))) {
              f.properties["@coarse"] = COARSE.metres;
              deferred.set(f, { r, full });
            }
          }
          out.push(f);
        }
      }
      // (Those whose coarse outline doesn't reach the box, widened by its error: not kept,
      // nor their shapes read, #955.)
      const far = new Set();
      const wide = COARSE && bbox ? widened(bbox, COARSE.metres) : null;
      const test = [...shapes.filter(([, r, huge]) => mayMiss(huge.c, r.b, bbox)).map(([f, , huge]) => [f, huge.c]), ...coarseOnes.filter(([, r, c]) => mayMiss(c, r.b, bbox)).map(([f, , c]) => [f, c])];
      const outlineOf = await loadBigs(test.map(([, c]) => c), stats.reads, MAX_REQUESTS);
      for (const [f, c] of test) if (!reaches(await outlineOf(c, stats.reads), wide)) far.add(f);
      if (far.size) {
        stats.far = far.size;
        for (const list of [shapes, coarseOnes]) keepOnly(list, ([f]) => !far.has(f));
        keepOnly(out, (f) => !far.has(f));
      }
      // Huge shapes, for the features that matched (or their coarse outlines).
      const bigOf = await loadBigs([...shapes.flatMap(([, , huge]) => huge), ...coarseOnes.map(([, , c]) => c)], stats.reads, MAX_REQUESTS);
      // (An area's, or a line's with its length the build's, "@length", #948: else its shape's.)
      for (const [f, r, c, huge] of coarseOnes) {
        const g = await bigOf(c, stats.reads);
        if (/Polygon$/.test(g?.type || "") || r.tags["@length"] !== undefined || !huge) setShape(f, g, r.o, r.p);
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
      return { type: "FeatureCollection", features: out, stats };
    },
  };
}
