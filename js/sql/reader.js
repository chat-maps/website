// The worker that reads the name index (js/goblin/names.js, async), for db.js's virtual
// table, which waits for it on shared memory: one answer at a time, as JSON, in chunks
// the size of the shared buffer.
import { openNames, areaSteps } from "../goblin/names.js";
import { decodePool } from "../goblin/namesdecode.js";
import { searchPlaces, describePlace, cutShort } from "../shared/places.js";
import { boundaryOf } from "../shared/boundaries.js";
import { rangeFetch } from "../shared/rangefetch.js";
import { openGoblin, featureTag } from "../goblin/index.js";
import { filterFor } from "../shared/filters.js";
import { neat, toBin } from "./shapebin.js";
import { labelPoint, geometryArea } from "../shared/measure.js";
import { qrankIn } from "../goblin/qrank.js";
import { armsOf } from "./junctions.js";
import { KEYS as KIND_KEYS } from "../goblin/kinds.js";

let names, port, ctrl, data, pending = null, sent = 0, goblinBase, goblin = null, namesBase;
// Every request, to the page's log.
// A query's read budget (bytes from the network; a read answered from what's read
// already is free): db.js says each query's ({ begin, budget }). A read is checked
// against it between batches, so may end a batch past it.
let spent = 0, budget = Infinity;
const mb = (b) => (b < 1048576 ? `${Math.round(b / 1024)} kB` : `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`);
// Stopped (the page's Stop): the query's reads and those it would make fail, till the next
// query begins; and the map's in flight are cancelled (mapStop).
let stopped = false, mapStop = new AbortController();
function withinBudget() {
  if (stopped) throw new Error("stopped");
  if (spent > budget) throw new Error(`over budget: this query has read ${mb(spent)}, over its ${mb(budget)} budget`);
}
const logged = (url, init) => (stopped ? Promise.reject(new Error("stopped")) : counted(fetch, url, init));
// (What's kept on disk, tools/sql/cache.mjs's, is free, in a plan too: #1049. The page's own
// fetch keeps nothing.)
const keeps = (f) => (fetch.kept ? Object.assign(f, { kept: fetch.kept }) : f);
// (Places' files a range at its own address: js/shared/rangefetch.js.)
const loggedRanges = (url, init) => counted(rangeFetch, url, init);
// The map's data's reads: pois' query is one big read, so stopped at its next fetch past
// the budget; and a query's reads still going once it's over (it failed, say) none of
// the next's, nor counted in its budget.
let epoch = 0, poisEpoch = -1;
// (A range's bytes are known before it's asked for: held against the budget as it starts,
// so reads made at once, a plan's dozens, stop at the budget, not past it once their
// headers come, #806: Italy's has_tag, 15 MB of a 5 MB budget, before a row.)
let held = 0;
const loggedMap = (url, init) => {
  if (poisEpoch !== epoch) return Promise.reject(new Error("that query is over"));
  withinBudget();
  const r = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
  const want = r && !fetch.kept?.(url, init) ? +r[2] - +r[1] + 1 : 0, mine = epoch;
  if (want && spent + held + want > budget) throw new Error(`over budget: this query needs at least ${mb(spent + held + want)}, over its ${mb(budget)} budget`);
  held += want;
  return counted(fetch, url, { ...init, signal: mapStop.signal }, true).finally(() => { if (mine === epoch) held -= want; });
};
// To the page: each request as it starts ({ started }), once its headers say its bytes
// ({ request }, for the log and the query's count), and once its body is read
// ({ settled }: its bytes, and whether the browser's cache answered it, its resource
// timing saying none was sent: transferSize 0; files.furfle.com lets it say, with
// Timing-Allow-Origin), for the page's live and cached counts as a query runs. (Not a
// query's that's over: the page has moved on.) The budget counts a request's bytes once
// its headers say them, cached or not.
let rid = 0;
async function counted(fetchFn, url, init, ranged = false) {
  const mine = epoch, t0 = performance.now(), range = init?.headers?.Range || "", id = ++rid;
  const say = (m) => { if (mine === epoch) postMessage(m); };
  say({ started: { id } });
  let res;
  try { res = await fetchFn(url, init); }
  catch (e) { say({ settled: { id, bytes: 0, failed: true } }); throw e; }
  // (The map's data, a range asked for and the whole file sent: once, #741's tags.bin,
  // 713 MB. Not counted, nor read: an error that says so, not "over budget". js/goblin
  // wants a range there; places' files may come whole from a local server.)
  if (ranged && range && res.status === 200) {
    res.body?.cancel().catch(() => {});
    say({ settled: { id, bytes: 0, failed: true } });
    throw new Error(`the server sent the whole of ${String(url).replace(/\?.*/, "")}, not the range asked for: run the query again`);
  }
  const len = res.headers.get("content-length"), kept = res.headers.get("x-kept") === "1";
  const note = (bytes) => { if (mine === epoch && !kept) spent += bytes; say({ request: { id, url: String(url), range, bytes, kept, ms: performance.now() - t0 } }); };
  const settle = async (bytes, read) => {
    if (kept) return say({ settled: { id, bytes, cached: true } });
    const t = await timingOf(res.url || String(url), read);
    say({ settled: { id, bytes, cached: !!t && t.transferSize === 0 && t.decodedBodySize > 0 } });
  };
  if (len != null) note(Number(len) || 0);
  if (!res.body) { if (len == null) note(0); settle(Number(len) || 0, 0); return res; }
  // (No length: a file the server compresses as it sends it (the map's data's kinds.json,
  // 1.5 MB, had counted as nothing). Its size once read: as sent, the browser's timing
  // says, else as read.)
  let read = 0;
  const body = res.body.pipeThrough(new TransformStream({
    transform(c, ctl) { read += c.byteLength; ctl.enqueue(c); },
    flush() {
      if (len != null) return void settle(Number(len) || 0, read);
      let name = res.url || String(url);
      try { name = new URL(name, self.location.href).href; } catch {}
      const bytes = performance.getEntriesByName?.(name)?.at(-1)?.encodedBodySize || read;
      note(bytes);
      settle(bytes, read);
    },
  }));
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}
// A request's resource timing, once the browser has it (soon after its body is read; none
// in a second: null; by the address read, res.url, rangeFetch's ?r=… too): one not yet taken, of its
// URL, its body's size if one has (a range of a file read a range at a time, many at once).
const taken = new WeakSet(), waiters = [];
new PerformanceObserver(() => { for (const w of waiters.splice(0)) w(); }).observe({ type: "resource" });
function timingOf(url, read) {
  let name = url;
  try { name = new URL(url, self.location.href).href; } catch {}
  const find = () => {
    const es = performance.getEntriesByName?.(name) || [];
    const e = es.find((x) => !taken.has(x) && x.decodedBodySize === read) || es.find((x) => !taken.has(x));
    if (e) taken.add(e);
    return e || null;
  };
  const e = find();
  if (e) return Promise.resolve(e);
  return new Promise((resolve) => {
    const w = () => { const e = find(); if (e) { clearTimeout(stop); resolve(e); } else waiters.push(w); };
    const stop = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); resolve(find()); }, 1000);
    waiters.push(w);
  });
}
// (Room for every read's timing, for counted.)
performance.setResourceTimingBufferSize?.(20000);
function chunk() {
  const n = Math.min(data.length, pending.length - sent);
  data.set(pending.subarray(sent, sent + n));
  sent += n;
  Atomics.store(ctrl, 1, n);
  Atomics.store(ctrl, 2, sent < pending.length ? 1 : 0);
  Atomics.store(ctrl, 0, 1);
  Atomics.notify(ctrl, 0);
}
// Where a query's time went, here (db.js asks at its end: { timing }): reading and
// decoding the index (searchMs: the reads' own time, network and all) and writing the
// answers (encodeMs).
let timing = { searchMs: 0, encodeMs: 0 };
function answer(msg) {
  const t0 = performance.now();
  pending = new TextEncoder().encode(JSON.stringify(msg));
  timing.encodeMs += performance.now() - t0;
  sent = 0;
  Atomics.store(ctrl, 3, 0);
  chunk();
}
// A batch of rows, as columns, only `fields` of them (the rest of the answer, `meta`,
// as JSON): [header length (4 bytes)][header JSON][each field's column, at a multiple
// of 4]: x and y as Int32Arrays, the rest as one UTF-8 string, its values joined by
// U+0001. (db.js rowsOf reads it.) From chunks as names.js searchColumns gives them
// ({ n, cols, area }), each from `from` on (a scan's first rows, sent already, left out).
const enc = new TextEncoder();
const INTS = new Set(["x", "y", "count", "least", "most", "later"]);
function answerRows(meta, chunks, fields) {
  const t0 = performance.now();
  const live = chunks.filter((c) => c.n > c.from);
  const n = live.reduce((k, c) => k + c.n - c.from, 0);
  const parts = fields.map((f) => {
    // (pois': always one chunk, whole.)
    if (f === "shape_bin") return new Uint8Array((live[0]?.cols[f] || new Int32Array(1)).buffer);
    if (INTS.has(f)) {
      const a = new Int32Array(n);
      let at = 0;
      for (const c of live) { if (c.cols[f]) a.set(c.cols[f].subarray(c.from), at); at += c.n - c.from; }
      return new Uint8Array(a.buffer);
    }
    const bits = live.map((c) => (c.cols[f] ? c.cols[f].bytes.subarray(c.cols[f].starts[c.from]) : new Uint8Array(c.n - c.from - 1).fill(1)));
    const out = new Uint8Array(bits.reduce((k, b) => k + b.length, 0) + Math.max(0, bits.length - 1));
    let at = 0;
    bits.forEach((b, i) => { if (i) out[at++] = 1; out.set(b, at); at += b.length; });
    return out;
  });
  const head = enc.encode(JSON.stringify({ ...meta, n, fields: fields.map((f, i) => [f, INTS.has(f) ? "i32" : f === "shape_bin" ? "bin" : "str", parts[i].length]) }));
  const pad = (k) => (k + 3) & ~3;
  const out = new Uint8Array(pad(4 + head.length) + parts.reduce((k, p) => k + pad(p.length), 0));
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  let at = pad(4 + head.length);
  for (const p of parts) { out.set(p, at); at += pad(p.length); }
  pending = out;
  timing.encodeMs += performance.now() - t0;
  sent = 0;
  Atomics.store(ctrl, 3, 1);
  chunk();
}

// A table's rows whose key starts with `prefix`, in every area `bbox` ([w, s, e, n])
// touches (every area, with none); addrall's, the planet's in one; addrcell's, in each of
// `cells` ("10/x/y", as tables.js picks them), `prefix` after the cell's ("10/x/y|35 "),
// in each area the cell touches. Read a piece (an area's, or a cell's in an area) at a
// time, for a table to read only as far as SQLite asks: first two blocks of the first
// piece, then that piece's rest and the next, then twice as many pieces at a time (read
// side by side). A first batch says the scan's id, for the next: { scan }.
const scans = new Map();
let lastScan = 0;
const meets = ([w, s, e, n], b) => !b || (w <= b[2] && e >= b[0] && s <= b[3] && n >= b[1]);
function cellBox(cell) {
  const [z, x, y] = cell.split("/").map(Number), k = 2 ** z;
  const lat = (yy) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / k))) * 180) / Math.PI;
  return [(x / k) * 360 - 180, lat(y + 1), ((x + 1) / k) * 360 - 180, lat(y)];
}
// (A region's cut may have no name index: its map's data is read all the same.)
function needNames() {
  if (!names) throw new Error("names, addresses and crossings need a name index, and this region's cut has none (made with --no-names): make the cut again without --no-names, into the same folder, to add it");
}
function piecesOf({ table, prefix, bbox, cells }) {
  if (!names.index.tables[table]) throw new Error(`this name index has no ${table} table (an older build?)`);
  const all = names.index.areas || [{ id: "", box: [-180, -90, 180, 90] }];
  if (table === "addrall") return [{ area: "", prefix }];
  if (table === "addrcell" || table === "addrst") return cells.flatMap((c) => all.filter((a) => meets(a.box, cellBox(c))).map((a) => ({ area: a.id, prefix: `${c}|${prefix}` })));
  return all.filter((a) => meets(a.box, bbox)).map((a) => ({ area: a.id, prefix }));
}
async function search(q) {
  needNames();
  // (An index without addrst, built before it: the cells' addresses, tables.js's test
  // keeping the street's.)
  if (q.table === "addrst" && !names.index.tables.addrst) q = { ...q, table: "addrcell", prefix: "" };
  // (addresses' osm, of an index built before its rows had ids: #777.)
  if (q.table.startsWith("addr") && q.fields?.includes("osm") && !names.index.addrids) throw new Error("addresses: this name index has no osm ids (built before #777)");
  // (And kind, of one built before its rows were a thing's each: #906.)
  if (q.table.startsWith("addr") && q.fields?.includes("kind") && !names.index.addrkinds) throw new Error("addresses: this name index has no kinds (built before #906)");
  const pieces = piecesOf(q);
  const scan = { id: ++lastScan, table: q.table, fields: q.fields, pieces, at: 0, skip: 0, group: 1, from: spent, unit: q.cells ? "cell" : "area", units: q.cells ? q.cells.length : pieces.length };
  scans.set(scan.id, scan);
  for (const old of scans.keys()) if (scans.size > 64) scans.delete(old); // (the oldest, unfinished)
  if (!pieces.length) return finish(scan, []);
  withinBudget();
  const [p] = pieces;
  const first = await names.searchColumns(scan.table, p.prefix, { area: p.area, maxBlocks: 2, partial: true, fields: scan.fields });
  withinBudget();
  const chunks = first.chunks.map((c) => ({ ...c, area: p.area, from: 0 }));
  scan.skip = chunks.reduce((k, c) => k + c.n, 0);
  if (!first.more) { scan.at = 1; scan.skip = 0; }
  return finish(scan, chunks);
}
async function more({ scan: id }) {
  const scan = scans.get(id);
  if (!scan) throw new Error("the index: that read is over");
  if (scan.pois) return morePois(scan);
  withinBudget();
  // What each piece would read, its lists read but not its blocks (names.plan): this
  // round's, and the next's read ahead, while this one's blocks are read. (Each round a
  // piece's lists, then its blocks, one after the other: the planet's Tim Hortons, 54
  // areas, 19 rounds of requests -> ….)
  scan.plans ||= [];
  const plan = (from, to) => { for (let i = from; i < Math.min(to, scan.pieces.length); i++) if (!scan.plans[i]) (scan.plans[i] = names.plan(scan.table, scan.pieces[i].prefix, { area: scan.pieces[i].area })).catch(() => {}); };
  const want = Math.min(scan.group, scan.pieces.length - scan.at);
  plan(scan.at, scan.at + want);
  plan(scan.at + want, scan.at + 3 * want);
  const plans = await Promise.all(scan.plans.slice(scan.at, scan.at + want));
  withinBudget();
  // (No more pieces side by side than the budget left pays for; and none, if the next
  // alone is more: stopped before it's read, not after, #579.)
  const fresh = (p) => p.fresh ?? p.bytes;
  if (spent + fresh(plans[0]) > budget) throw new Error(`over budget: this query needs at least ${mb(spent + fresh(plans[0]))}, over its ${mb(budget)} budget`);
  let bytes = 0, n = 0;
  while (n < want && (n === 0 || bytes + fresh(plans[n]) <= budget - spent)) bytes += fresh(plans[n++]);
  const group = scan.pieces.slice(scan.at, scan.at + n);
  const found = await Promise.all(group.map(async ({ area, prefix }, i) => skipped((await names.searchColumns(scan.table, prefix, { area, maxBlocks: Infinity, fields: scan.fields })).chunks.map((c) => ({ ...c, area, from: 0 })), i ? 0 : scan.skip)));
  withinBudget();
  scan.at += group.length;
  scan.skip = 0;
  scan.group *= 2;
  return finish(scan, found.flat());
}
// Chunks without their first `skip` rows (sent already).
function skipped(chunks, skip) {
  for (const c of chunks) { const k = Math.min(skip, c.n); c.from = k; skip -= k; }
  return chunks;
}
// Towns' names, regions and countries (#561), for tables.js's town, region and country
// columns: { towns: ids } -> { towns: { id: [name, region, country] } } ("": none; builds
// before #561 have no region or country), from
// the index's towns table (keyed by id: base 36, every key as wide; a row's town id has no
// leading zeros). Each looked up once a page, side by side (a town's neighbours' ids are
// near its own, in one block); asked only for the rows a query keeps.
// crossings' (tables.js): whether this index's cross table is both ways round (#575), and
// if so, which of the prefixes said has less to read in the areas `bbox` touches (the
// first's, with only one said). ({ crossUnder: [a, b], bbox } -> { both, pick: 0 or 1 }.)
async function crossUnder({ crossUnder: prefixes, bbox }) {
  needNames();
  const both = !!names.index.tables.cross?.both;
  if (!both || prefixes.length < 2) return { both, pick: 0 };
  const areas = piecesOf({ table: "cross", prefix: "", bbox }).map((p) => p.area);
  const bytes = await Promise.all(prefixes.map(async (p) => (await Promise.all(areas.map((area) => names.plan("cross", p, { area })))).reduce((n, x) => n + x.bytes, 0)));
  return { both, pick: bytes[1] < bytes[0] ? 1 : 0 };
}
const townName = new Map(); // id -> [name, region, country]
async function townsOf({ towns: ids }) {
  const want = [...new Set(ids)].filter((id) => id && !townName.has(id));
  if (want.length) {
    // (The ids' width: the table's first key's, as its list of pages says: ["00000", size].)
    const width = names.index.tables.towns?.pages?.find((p) => Array.isArray(p))?.[0].length ?? 0;
    withinBudget();
    // (Two blocks: an id that starts a block spans it and the one before, whose last key
    // may be the same; asked for one, search gives none, and the town had no name.)
    await Promise.all(want.sort().map(async (id) => {
      const key = id.padStart(width, "0"), r = await names.search("towns", key, { area: "", maxBlocks: 2 });
      const t = r.rows.find((x) => x.key === key);
      townName.set(id, [t?.name ?? "", t?.region ?? "", t?.country ?? ""]);
    }));
  }
  return { towns: Object.fromEntries(ids.map((id) => [id, townName.get(id) ?? ["", "", ""]])) };
}
function finish(scan, chunks) {
  const done = scan.at >= scan.pieces.length;
  if (done) scans.delete(scan.id);
  // (How far, in the table's units: areas, or cells.)
  const read = done ? scan.units : Math.round((Math.min(scan.at + (scan.skip ? 1 : 0), scan.pieces.length) / scan.pieces.length) * scan.units);
  // (areaSteps: names' area, log2 of its m², in eighths, names-8: tables.js's to say.)
  return { scan: scan.id, chunks, fields: scan.fields, done, areas: scan.units, read, unit: scan.unit, ...(areaSteps(names.index) !== 1 ? { areaSteps: areaSteps(names.index) } : {}) };
}

// pois: the map's data (a goblin sidecar, js/goblin/index.js) in a box, with a tag
// (rules, js/shared/rules.js: [{ amenity: "cafe" }]): every feature at once, one batch.
// kind: the tag's "key=value"; osm: "n123", "w45", "r6"; x and y: its point (a shape's,
// its box's middle); tags, JSON; shape, its GeoJSON geometry; members, a relation's as JSON
// ([{ osm: "n123", role: "platform" }, …]; [] for a node or a way).
// With a limit (SQLite's, tables.js: rows it wants at most), two batches: first the
// tiles the counts say have the most matches in the box, enough for the limit twice
// over; then, only if SQLite asks for more, every feature as above but those.
const MAX_AHEAD = 4 * 1048576; // (bytes)
let TAG_MIN = 2 * 1048576; // (a kind's read under it: not the index's, its pages alone a few hundred kB)
const KIND_TILES = 64; // (a kind and another key's tag in a box of more tiles: the index, #789)
const SOME_ROWS = 32768; // (bytes: a tile's, some thousand rows, read first for a limit with no tag)
// (A tag the index has whole, #1035. Where listing the box's tiles alone reads LIST_DEAR or
// more, France's, the index first: read if the tag's pages need at most RARE_PAGES and its
// blocks RARE_BLOCKS. Elsewhere the tiles are priced first, for little; the index, whose
// root alone is 1 MB, only looked at if they need TILES_DEAR or more.)
let LIST_DEAR = 1048576, TILES_DEAR = 6 * 1048576;
const RARE_PAGES = 524288, RARE_BLOCKS = 3 * 1048576;
const TAG_FIRST = 8; // (blocks: a has_tag() with a limit, anywhere: its first read, #730)
// ring: the rows whose shape meets the box, not only those whose point is in it (#719,
// crosses(): js/goblin/index.js query's ring), the tiles round the box's too. Without: by
// their points (query's points), so a feature whose point is outside the box has no huge
// shape read for it, nor its members' (#779): its row isn't kept. Nor a routes block whose
// rows' points miss it (#724).
// Of a rule's tags, one the tag index has every feature with, the likeliest to be fewest
// (pois, below): { stats: the index's of its keys (null: no index), tag: [key, value] or null }.
async function wholeTag(rule) {
  const stats = await readMap((g) => (g.hasTags ? g.tagKeys(Object.keys(rule)) : null));
  if (!stats) return { stats, tag: null };
  const fewest = ([k, v]) => (v === "*" ? stats[k].records : stats[k].records / Math.max(1, stats[k].values));
  const [tag = null] = Object.entries(rule).filter(([k]) => stats[k]?.outside === 0).sort((a, b) => fewest(a) - fewest(b));
  return { stats, tag };
}
// What reading a tag's blocks by the index would take, wherever they are: bytes, their pages
// read to say; or Infinity, those not read, if they and 100 bytes a block (gzipped, at
// least) are over `most`.
const atLeast = (p) => p.pageBytes + (p.pageBytes ? 100 * p.these : 0); // (pages all read or kept: their blocks may be too, the plan says)
async function indexNeeds([k, v], bbox, boxes, filter, most) {
  return readMap(async (g, signal) => {
    const p = await g.tagPlan(k, v);
    if (atLeast(p) > most) return Infinity;
    return (await g.query({ tagged: [k, v], bbox, ...(boxes ? { boxes } : {}), filter, shapes: false, plan: true, signal })).bytes;
  }).catch((e) => { if (/over budget/.test(e?.message)) throw e; return Infinity; });
}

async function pois({ rules, anyKind = false, relation = null, byId = null, tagged = null, bbox, boxes, fields, ahead = false, limit = null, rank = null, ring = false, costly = false, alt = null, later: lazy = false, biggest = false }) {
  const filter = filterFor(["rules", rules]);
  // (Huge shapes and relations' shapes from their members: read only for the rows whose
  // shape SQLite reads (tables.js asks: laterRows), #860. Not for intersects(), which
  // keeps rows by their shapes.)
  const later = lazy && !ring && wantsShapes(fields);
  const shapes = { shapes: wantsShapes(fields), ...(later ? { later: true } : {}) };
  // A relation by its id, anywhere (#685: js/goblin/index.js relation), if its tags pass;
  // a way or node the same (#798: byId), where the build has ways.bin and nodes.bin.
  if ((relation != null || byId) && !bbox) {
    const { type, id } = byId || { type: "relation", id: relation };
    const fc = await readMap((g, signal) => {
      if (type !== "relation" && !(type === "way" ? g.hasWays : g.hasNodes)) throw new Error(`pois: this map's data can't find a ${type} by its id alone (it has no ${type}s.bin): a box too, within(geom, …)`);
      return g.byId(type, id, { shapes: wantsShapes(fields), members: fields.includes("members"), signal });
    });
    const tagsOf = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => k[0] !== "@"));
    const kept = fc.features.filter((f) => filter(tagsOf(f.properties), type, id));
    const b = kept[0]?.properties["@bbox"];
    const ranks = fields.includes("flags") && b ? await ranksIn(b) : null;
    return { scan: 0, chunks: [poiChunk(kept, { rules, anyKind, fields, ranks })], fields, done: true, areas: 1, read: 1, unit: type };
  }
  // A tag without a kind (#730: js/goblin/index.js query's tagged): the by-kind copy's
  // blocks the tag index says have it, anywhere (no box: the world's) or in the box.
  // Each read's cost checked first (the index's pages, then the blocks they say), so a tag
  // in too many blocks fails before it reads them, not thousands of requests in. With a
  // limit, its blocks a few at a time (TAG_FIRST, then 4× as many each time), till it has
  // the rows.
  // With a box, the box's tiles first, if they fit the budget (#789): the index has only
  // the by-kind copy's records (poi, land, routes; a rare key's of the rest), and every
  // block with the tag, wherever it is. The tiles have them all, and only the box's.
  // A kind and another key's tag (alt, tables.js): the tag index's blocks with the tag, if
  // they're cheaper than every feature of the kind in the box (#789). The by-kind copy has
  // every record of every kind: none missed. (Not a ring's: the index's are by points.)
  if (alt && bbox && !ahead && !ring) {
    // (In a box of many tiles, by the index's own counts, read cheaply: the tag in under
    // a quarter of the kind's blocks. A plan of the kind there reads much of the copy's
    // directory itself: France's bus routes', 16 MB, where the index has them all for 3.
    // In a smaller box, both planned, the kind's first: the index's only if its pages
    // alone cost less.)
    const [k, v, kk, kv] = alt;
    // (A kind's read under TAG_MIN: read, the index's pages not even looked at.)
    const choice = await readMap(async (g, signal) => {
      if (!g.hasTags) return null;
      const many = (await g.tilesFor(bbox)).length > KIND_TILES;
      const byKind = many ? Infinity : (await g.query({ bbox, ...(boxes ? { boxes } : {}), filter, points: true, shapes: false, plan: true, signal })).bytes;
      if (byKind < TAG_MIN) return null;
      const p = await g.tagPlan(k, v);
      if (spent + p.pageBytes > budget) return null;
      if (many) return 4 * p.blocks < (await g.tagPlan(kk, kv)).blocks ? [k, v] : null;
      if (p.pageBytes >= byKind) return null;
      const byTag = p.pageBytes + (await g.query({ tagged: [k, v], bbox, ...(boxes ? { boxes } : {}), filter, shapes: false, plan: true, signal })).bytes;
      return byTag < byKind ? [k, v] : null;
    }).catch((e) => { if (/over budget/.test(e?.message)) throw e; return null; });
    if (choice) tagged = choice;
  }
  // (The tiles alone first, not the by-kind copy for its themes: the copy can't narrow a
  // key that isn't a kind's, and planning it reads much of its directory, 19 MB in a box
  // round Paris, before a byte of the answer, #806. The tiles alone: a plan of under 1 MB
  // for all of France, a read about the same (Paris's: 39 MB, the copy's 38), and the
  // plan's cost is the read's, so what an error says it needs is enough.)
  // (But of a tag the index has every feature with, whichever reads less, #1035: cheese
  // vending machines, 3.2 MB for the world's by the index; France's tiles 26 MB, 4 to say so.)
  let tilesNeed = Infinity, tilesOnly = false, byIndex = false;
  let whole = null;
  const wholeOf = async () => (whole ||= await wholeTag(rules[0] || {}));
  const mayIndex = tagged && anyKind && bbox && !ahead && !ring;
  if (mayIndex && await readMap((g) => g.listNeeds(bbox, boxes)) >= LIST_DEAR) {
    const { tag } = await wholeOf();
    if (tag) byIndex = await indexNeeds(tag, bbox, boxes, filter, RARE_PAGES) <= Math.min(RARE_BLOCKS, budget - spent);
  }
  if (tagged && anyKind && bbox && !ahead && !byIndex) {
    const p = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, points: true, shapes: false, plan: true, copy: false, signal })).catch((e) => { if (/over budget/.test(e?.message)) throw e; return null; });
    if (p && mayIndex && p.bytes >= TILES_DEAR && (await wholeOf()).tag) {
      const most = Math.min(p.bytes, budget - spent);
      byIndex = await indexNeeds(whole.tag, bbox, boxes, filter, most / 8) < most;
    }
    if (byIndex) tilesNeed = p.bytes;
    else if (p && spent + p.bytes <= budget) { tagged = null; tilesOnly = true; }
    else if (p) {
      tilesNeed = p.bytes;
      // (Over, the tiles alone: the copy for its themes may fit, if the rest of the tiles
      // do. France's: 732 MB alone, 400 with the copy. Its plan's reads held to the
      // budget: over it, as if it didn't fit.)
      const held = ["poi", "land", "routes"].reduce((n, t) => n + (p.themes?.[t] || 0), 0);
      if (spent + p.bytes - held <= budget) {
        const c = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, points: true, shapes: false, plan: true, signal })).catch(() => null);
        if (c && spent + c.bytes <= budget) tagged = null;
      }
    }
  }
  // has_tag() alone, by the index (#789): only if it has every feature with the key, else
  // refused, not part of the answer. (A kind's and another key's, alt: the copy has every
  // record of a kind, so it's complete. A build before it can't say: as before.)
  // Of several tags, one the index has every feature with, the likeliest to be fewest (its
  // records over its values, by the root alone; a key alone, all its records): every row
  // has every tag, so any one's blocks have them all (#872: has_tag(tags,
  // 'amenity=vending_machine') and description = 'goat cheese', not by description's).
  // None, and a limit (SQLite's: any rows it wants, no order): the first key's blocks,
  // till they have the rows; refused only if they have fewer.
  let short = null;
  if (tagged && anyKind && !ahead) {
    const { stats, tag } = await wholeOf();
    if (stats) {
      if (tag) tagged = tag;
      else {
        const [k] = tagged;
        const why = `the tag index doesn't have every feature with ${k}: some roads, buildings or points have it, and only their tiles do`;
        const err = bbox && tilesNeed < Infinity ? `over budget: has_tag(tags, '${k}') in this box needs at least ${mb(spent + tilesNeed)}, its tiles (${why}), over its ${mb(budget)} budget. Add another tag (tags ->> 'amenity' = 'cafe'), or a smaller box` : `has_tag(tags, '${k}') needs a box (within(geom, …)) or another tag (tags ->> 'amenity' = 'cafe'): ${why}`;
        if (!(limit > 0)) throw new Error(err);
        short = (found) => new Error(`${err}. (With the limit: ${found} found in the tag index, of the ${limit} asked for)`);
      }
    }
  }
  if (tagged) {
    const [k, v] = tagged;
    // (Over budget with a box: what its tiles would need, the whole answer, if less.)
    const over = (bytes) => { if (spent + bytes > budget) throw new Error(`over budget: this query needs at least ${mb(spent + Math.min(bytes, tilesNeed))}, over its ${mb(budget)} budget`); };
    const read = (slice) => readMap(async (g, signal) => {
      if (!g.hasTags) throw new Error("pois: this map's data has no tag index (built before #730): has_tag() needs a kind and a box");
      // (A block: 100 bytes at least, gzipped. Seamarks anywhere: 38,305 blocks, refused
      // here, not after 4.5 MB of pages say they're 69 MB.)
      const p = await g.tagPlan(k, v, slice);
      over(atLeast(p));
      const q = { tagged: slice ? [k, v, ...slice] : tagged, bbox: bbox || [-180, -90, 180, 90], ...(boxes ? { boxes } : {}), filter, tagsApart: true, ...shapes, members: fields.includes("members"), signal };
      over((await g.query({ ...q, plan: true })).bytes);
      return g.query(q);
    });
    let features;
    if (limit > 0) {
      const blocks = (await readMap((g) => g.hasTags ? g.tagPlan(k, v, [0, 0]) : { blocks: 0 })).blocks;
      const seen = new Set();
      features = [];
      for (let at = 0, n = TAG_FIRST; at < blocks && features.length < limit; at += n, n *= 4) {
        for (const f of (await read([at, at + n])).features) if (!seen.has(f.id)) { seen.add(f.id); features.push(f); }
      }
      // (Of a key the index doesn't have whole: enough rows, the answer; fewer, maybe not.)
      if (short && features.length < limit) throw short(features.length);
    } else features = (await read(null)).features;
    // (popularity: the box's ranks; anywhere, none to read: empty.)
    const ranks = fields.includes("flags") && bbox ? await ranksIn(bbox) : null;
    return { scan: 0, chunks: [poiChunk(features, { rules, anyKind, fields, ranks, later })], fields, done: true, areas: 1, read: 1, unit: "box" };
  }
  // ahead: a join's inner reads, the whole of them at once (tables.js holds them): only if
  // that's cheap, what it would read at most a quarter of the budget left and MAX_AHEAD.
  if (ahead) {
    const plan = await readMap(async (g, signal) => g.query({ bbox, filter, ring, points: !ring, plan: true, signal })).catch((e) => { if (/over budget/.test(e?.message)) throw e; return null; });
    if (!plan || plan.bytes > Math.min(MAX_AHEAD, (budget - spent) / 4)) return { declined: true };
  }
  // biggest: the rows biggest first, by size_m2 (SQLite's order by size_m2 desc, tables.js,
  // #856), as many as the limit at first, then twice as many each time SQLite asks for more:
  // the by-kind copy's blocks that may have the biggest read first (js/goblin/index.js
  // biggest). A copy that can't say: every row, then in that order, as SQLite would have
  // made it (each's size the exact one, its shape read if that's what says). biggest "pop":
  // by popularity (order by popularity desc, #869), the same way, by the refs' "@pop"s.
  if (biggest && bbox && !ahead && !ring && !anyKind) {
    const byPop = biggest === "pop";
    const ranks = fields.includes("flags") || byPop ? await ranksIn(bbox) : null;
    const q = { rules, anyKind, bbox, boxes, fields, filter, later, ranks: fields.includes("flags") ? ranks : null };
    const read = { bbox, ...(boxes ? { boxes } : {}), filter, points: true, tagsApart: true, ...shapes, members: fields.includes("members") };
    const walk = await readMap((g, signal) => g.biggest({ ...read, signal }, byPop ? popOf : sizeOf, byPop ? "pop" : "size"));
    const n = boxes?.length || 1;
    if (walk) {
      const scan = { id: ++lastScan, pois: q, walk, want: Math.max(1, +limit || 64), areas: n };
      scans.set(scan.id, scan);
      for (const old of scans.keys()) if (scans.size > 64) scans.delete(old);
      return nextBiggest(scan);
    }
    const fc = await readMap((g, signal) => g.query({ ...read, signal }));
    const unsure = byPop ? [] : fc.features.filter((f) => f.properties["@later"] && featureTag(f, "@size") == null);
    if (unsure.length) await readMap((g, signal) => g.shapesFor(unsure, { signal }));
    const sized = fc.features.map((f) => [byPop ? popOf(f, ranks) : sizeOf(f), f]).sort((a, b) => b[0] - a[0]).map(([, f]) => f);
    return { scan: 0, chunks: [poiChunk(sized, q)], fields, done: true, areas: n, read: n, unit: "box" };
  }
  // Every feature in a big box with a limit (no tag, so no counts for densest): its tiles a
  // few at a time till they have the rows twice over, the deepest first (everyday features;
  // a shallow tile's are a whole sea's ferries and cables, their points in the box, their
  // shapes huge and mostly outside a place's outline), the smallest of those with some rows
  // first (SOME_ROWS: a city's, 6 MB, is 200,000 rows to make for ten), the tiniest last. If
  // SQLite asks for more, the next few (morePois), not the whole box: over budget only if
  // the rows it wants really are that far in. So a limit answers at once. In a place's
  // outline (rank, its cover), the tiles that meet it before any that don't (#953:
  // Canada's box reaches well past it, and its smallest tiles are outside: 78,000 rows made for one).
  if (limit > 0 && costly && anyKind && !ahead) {
    const small = (t) => (t.bytes < SOME_ROWS ? 1 : 0);
    const near = rank && new Set((await readMap((g) => g.tilesFor(bbox, undefined, rank))).map((t) => t.tip));
    const far = (t) => (near && !near.has(t.tip) ? 1 : 0);
    const tiles = (await readMap((g) => g.tilesFor(bbox))).sort((a, b) => far(a) - far(b) || b.zoom - a.zoom || small(a) - small(b) || a.bytes - b.bytes).map((t) => t.tip);
    const q = { rules, anyKind, bbox, boxes, fields, filter, ring, later, ranks: fields.includes("flags") ? await ranksIn(bbox) : null };
    const scan = { id: ++lastScan, pois: q, seen: new Set(), areas: boxes?.length || 1, tiles, at: 0, step: 1 };
    const features = await nextTiles(scan, 2 * limit);
    scans.set(scan.id, scan);
    for (const old of scans.keys()) if (scans.size > 64) scans.delete(old);
    const done = scan.at >= tiles.length;
    if (done) scans.delete(scan.id);
    return { scan: done ? 0 : scan.id, chunks: [poiChunk(features, q)], fields, done, areas: scan.areas, read: done ? scan.areas : 0, unit: "box" };
  }
  // Every feature in a box over 1 km across (#766: tables.js costly): what it would read,
  // first, so a box too big fails at once with what it needs, not reads till it's over.
  // (At least: the plan has no huge shapes, #779. Those the budget's usual check stops.)
  if (costly && !ahead) {
    const p = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, ring, points: !ring, shapes: wantsShapes(fields), members: fields.includes("members"), plan: true, ...(tilesOnly ? { copy: false } : {}), signal }));
    // (junctions' read, its arms: every way's, and a road's tag to suggest.)
    const [what, eg] = fields.includes("arms") ? ["way", "tags ->> 'highway' = 'residential'"] : ["feature", "tags ->> 'amenity' = 'cafe'"];
    if (spent + p.bytes > budget) throw new Error(`over budget: every ${what} in this box needs at least ${mb(spent + p.bytes)}, over its ${mb(budget)} budget. Add a tag (${eg}), or a smaller box`);
  }
  const q = { rules, anyKind, bbox, boxes, fields, filter, later, ranks: fields.includes("flags") ? await ranksIn(bbox) : null };
  // (Every kind: no key's counts to rank its tiles by; a small box, read whole. A ring: its
  // tiles' counts aren't the box's, read whole too.)
  const tips = limit && !ahead && !anyKind && !ring ? await densest({ ...q, boxes: rank || boxes }, limit).catch((e) => { if (/over budget/.test(e?.message)) throw e; return null; }) : null;
  const fc = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, ring, points: !ring, tagsApart: true, ...shapes, members: fields.includes("members"), ...(tips ? { tips } : {}), ...(tilesOnly ? { copy: false } : {}), signal }));
  const n = boxes?.length || 1;
  if (!tips) return { scan: 0, chunks: [poiChunk(fc.features, q)], fields, done: true, areas: n, read: n, unit: "box" };
  // (The rest, if SQLite asks: more() reads it.)
  const scan = { id: ++lastScan, pois: q, seen: new Set(fc.features.map((f) => f.id)), areas: n };
  scans.set(scan.id, scan);
  for (const old of scans.keys()) if (scans.size > 64) scans.delete(old);
  return { scan: scan.id, chunks: [poiChunk(fc.features, q)], fields, done: false, areas: n, read: 0, unit: "box" };
}
// pois' popularity (#596): the name index's QRank by cell (qrank.bin), over the box and a
// cell round it (a feature's cell there is its name row's point's: near the box's edge,
// maybe the next). Its blocks kept, for the next query. Null: an index without one. A build
// whose records carry their own ("@pop", #869): none read, an empty map (POI_FIELDS.flags).
const qrankBlocks = new Map();
async function ranksIn(bbox) {
  // (Opened to say, if it isn't yet: a page's first query read all of France's ranks, 8.6 MB.)
  if ((await readMap((g) => g.info.popularity)) === "@pop") return new Map();
  const n = await names, qr = n?.index.qrank;
  if (!qr) return null;
  const d = 360 / 2 ** qr.zoom, clamp = (v, a) => Math.max(-a, Math.min(a, v));
  return qrankIn(namesBase, qr, [clamp(bbox[0] - d, 180), clamp(bbox[1] - d, 85), clamp(bbox[2] + d, 180), clamp(bbox[3] + d, 85)], { fetch: logged, blocks: qrankBlocks });
}
// The rest of a pois read with a limit: every feature but those of its first batch.
// A big box's next tiles (scan.tiles, from scan.at, scan.step at a time and twice as many
// each time), till they have `want` rows not had before, or there are none left.
async function nextTiles(scan, want) {
  const { bbox, boxes, fields, filter, ring } = scan.pois;
  const features = [];
  while (scan.at < scan.tiles.length && features.length < want) {
    const tips = new Set(scan.tiles.slice(scan.at, scan.at + scan.step));
    scan.at += scan.step;
    scan.step *= 2;
    const fc = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, ring, points: !ring, tagsApart: true, ...shapesOf(scan.pois), members: fields.includes("members"), tips, signal }));
    for (const f of fc.features) if (!scan.seen.has(f.id)) { scan.seen.add(f.id); features.push(f); }
  }
  return features;
}
// A row's popularity (pois' popularity): the build's "@pop" (#869), else its wikidata
// item's in ranks (ranksIn's), 0 none.
export function popOf(f, ranks = null) {
  const pop = featureTag(f, "@pop");
  if (pop != null) return +pop;
  const w = /^\s*Q(\d+)\s*$/.exec(featureTag(f, "wikidata") || "");
  return w && ranks ? ranks.get(+w[1]) || 0 : 0;
}
// biggest's next rows (scan.walk), scan.want of them, twice as many the next time.
async function nextBiggest(scan) {
  const { features, done } = await readMap((g, signal) => scan.walk.next(scan.want, signal));
  scan.want *= 2;
  if (done) scans.delete(scan.id);
  return { scan: done ? 0 : scan.id, chunks: [poiChunk(features, scan.pois)], fields: scan.pois.fields, done, areas: scan.areas, read: done ? scan.areas : 0, unit: "box" };
}
async function morePois(scan) {
  if (scan.walk) return nextBiggest(scan);
  if (scan.tiles) {
    const features = await nextTiles(scan, 1);
    const done = scan.at >= scan.tiles.length;
    if (done) scans.delete(scan.id);
    return { scan: scan.id, chunks: [poiChunk(features, scan.pois)], fields: scan.pois.fields, done, areas: scan.areas, read: done ? scan.areas : 0, unit: "box" };
  }
  scans.delete(scan.id);
  const { bbox, boxes, fields, filter } = scan.pois;
  // (By points: densest's tiles take no ring.)
  const fc = await readMap((g, signal) => g.query({ bbox, ...(boxes ? { boxes } : {}), filter, points: true, tagsApart: true, ...shapesOf(scan.pois), members: fields.includes("members"), signal }));
  const rest = fc.features.filter((f) => !scan.seen.has(f.id));
  return { scan: scan.id, chunks: [poiChunk(rest, scan.pois)], fields, done: true, areas: scan.areas, read: scan.areas, unit: "box" };
}
// The last whole answers of pois(), by what was asked: a query run again with another
// select, group by or order, its rows and columns the same, has them at once, not made again
// (72,000 roads: ~170 ms, #814). Small ones too: a join's, one for each of its first table's
// rows (homes round each of Waterloo's 19 stations: 120 of a rerun's 160 ms, made again).
let KEEP = 256;
let KEEP_BYTES = 64 * 1048576; // (all of them)
const answers = new Map(); // what was asked -> { res, bytes }, the last used last
let keptBytes = 0;
async function poisKept(q) {
  const key = JSON.stringify(q), was = answers.get(key);
  if (was) { answers.delete(key); answers.set(key, was); return was.res; }
  const res = await pois(q);
  if (!res.done || !res.chunks?.[0]) return res;
  const bytes = Object.values(res.chunks[0].cols).reduce((n, c) => n + (c.byteLength ?? c.bytes.length + c.starts.byteLength), 0);
  if (bytes > KEEP_BYTES) return res;
  answers.set(key, { res, bytes });
  keptBytes += bytes;
  for (const [k, a] of answers) { if (answers.size <= KEEP && keptBytes <= KEEP_BYTES) break; answers.delete(k); keptBytes -= a.bytes; }
  return res;
}
// (For tests: pois() on this map's data and budget, without the worker's messages.)
export const forTests = { pois, more, laterRows, poisKept, answers, keepBytes(n) { KEEP_BYTES = n; }, keep(n) { KEEP = n; }, forget() { answers.clear(); keptBytes = 0; }, tagMin(n) { TAG_MIN = n; }, tilesDear(list = 1048576, tiles = 6 * 1048576) { LIST_DEAR = list; TILES_DEAR = tiles; }, mapFetch: (url, init) => loggedMap(url, init), spent: () => spent, readMap: (read) => readMap(read), cold(base) { this.use(null); goblin = null; goblinBase = base; }, use(g, b = Infinity) { answers.clear(); goblin = Promise.resolve(g); budget = b; spent = 0; epoch++; stopped = false; mapStop = new AbortController(); } };
// The map's data, read for this query (its reads counted, and stopped once it's over
// budget: signal).
// The map data's cache: about this much memory (#842, js/goblin/index.js estimate), not so
// many entries, of whatever size. (The planet's cafés, their chunks' bytes and records and
// the head columns that chose them, are ~700 MB: more than this.)
const CACHE_BYTES = 256 * 1048576;
async function readMap(read) {
  poisEpoch = epoch;
  // (A big cache: its 1024 pieces, oldest out first, and a query over Ontario pushed out
  // its own first reads: run again, it read 9.9 MB of its 13 again. Its memory: no more.)
  goblin ||= openGoblin(goblinBase, { fetch: keeps(loggedMap), cacheSize: Infinity, cacheBytes: CACHE_BYTES, lazy: true });
  goblin.catch(() => (goblin = null));
  const stop = new AbortController();
  try { return await read(await goblin, stop.signal); } finally { stop.abort(); poisEpoch = -1; withinBudget(); }
}
// The tiles to read first for `limit` rows: by the counts (#523), the most matches in the
// box first (a tile's count times the share of it in the box, or in boxes: a place's
// outline's, finely (tables.js: 64 by 64), so the densest of its box isn't a neighbour's:
// the Netherlands' box, the Caribbean to Germany), till they're twice the
// limit. Null if that's every tile with any, or the map's data has no counts.
// (The counts are a guess: a has_tag(), a like, within() keep fewer. The second batch
// reads whatever the first lacked.)
async function densest({ rules, bbox, boxes }, limit) {
  const [key] = Object.keys(rules[0]), value = rules[0][key];
  const tiles = await readMap((g) => g.counts({ key, bbox, boxes }));
  if (!tiles) return null;
  const areaOf = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const ranked = tiles.map((t) => {
    const share = Math.min(1, (boxes || [bbox]).reduce((n, b) => n + areaOf(meet(t.bbox, meet(b, bbox))), 0) / (areaOf(t.bbox) || 1));
    const n = (t.counts || []).reduce((m, c, i) => { const v = t.entries[i][0]; return m + (typeof v === "string" && (value === "*" || v === value) ? c : 0); }, 0);
    return { tip: t.tip, n: n * share };
  }).filter((t) => t.n > 0).sort((a, b) => b.n - a.n);
  const tips = new Set();
  let sum = 0;
  for (const t of ranked) { if (sum >= 2 * limit) break; tips.add(t.tip); sum += t.n; }
  return tips.size && tips.size < ranked.length ? tips : null;
}
// Features as pois' rows: only the fields asked for (a feature's tags and shape as JSON
// are the dear ones). A shape's JSON kept, by its geometry, which the map's data hands
// out again for the same feature. A way's or relation's shape that's a point is none: the
// map's data has only its point, its shape being the basemap's (a plain building, a
// wood), so null, not a point that isn't its shape (#608).
// A way's point by its index in its shape (a junction's), as lon and lat; none if its shape
// isn't there.
function pointOf(g, i) {
  const c = g?.type === "LineString" ? g.coordinates : g?.type === "Polygon" ? g.coordinates[0] : null;
  const pt = c?.[i];
  return pt ? { lon: Math.round(pt[0] * 1e7) / 1e7, lat: Math.round(pt[1] * 1e7) / 1e7 } : {};
}
const wantsShapes = (fields) => ["shape", "shape_bin", "junctions", "arms"].some((f) => fields.includes(f));
// (A scan's later queries: with later as its first's.)
const shapesOf = (q) => ({ shapes: wantsShapes(q.fields), ...(q.later ? { later: true } : {}) });
// The fields a row with its shape left for later (index.js query's later, "@later") has
// only once it's read (laterRows): its shape, and what's made from it (its area, an
// outline's till then; its junctions' points).
const LATER = new Set(["shape", "shape_bin", "area", "junctions", "arms"]);
// Batches with rows whose shapes are for later: id -> their features, the last LATER_KEPT.
const laterBatches = new Map();
const LATER_KEPT = 256;
let lastLater = 0;
function keepLater(features) {
  const id = ++lastLater;
  laterBatches.set(id, features);
  for (const k of laterBatches.keys()) { if (laterBatches.size <= LATER_KEPT) break; laterBatches.delete(k); }
  return id;
}
// Rows of a batch with shapes for later, theirs read now (tables.js, as SQLite reads a
// shape): { later: id, rows: [i, …], fields } -> a batch of those rows, those fields (as
// pois' rows go, answerRows: shape_bin's ints as they are, not JSON's numbers).
async function laterRows({ later: id, rows, fields }) {
  const features = laterBatches.get(id);
  if (!features) throw new Error("pois: that batch's shapes aren't held any more: run the query again");
  laterBatches.delete(id);
  laterBatches.set(id, features);
  const fs = rows.map((i) => features[i]);
  await readMap((g, signal) => g.shapesFor(fs, { signal }));
  return { chunks: [poiChunk(fs, { fields })], fields };
}
// A row's kind where the query names none (anyKind: has_tag() alone, a box, an id, #748):
// the tag has_tag() asked for, if it's a kind and the feature has it; else the feature's
// first kind (js/goblin/kinds.js KEYS' order: amenity before shop, building late); none, NULL.
// One row a feature still: a cafe that's a bakery too is counted once.
function anyKindOf(p, rule) {
  for (const k in rule) if (KIND_KEYS.includes(k) && p[k] != null && [rule[k]].flat().some((v) => v === "*" || v === p[k])) return `${k}=${p[k]}`;
  for (const k of KIND_KEYS) if (p[k] != null) return `${k}=${p[k]}`;
  return null;
}
// What a field is, for a feature (its tags in its properties, or apart: index.js tagsApart).
const isShaped = (f) => f.geometry && (f.geometry.type !== "Point" || f.properties["@type"] === "node");
const POI_FIELDS = {
  // (Without a tag, anyKind: has_tag()'s tag or its first kind, anyKindOf, #748.)
  kind: (f, { rules, anyKind }) => { if (anyKind) return anyKindOf(f.tags || f.properties, rules[0]); for (const key in rules[0]) return `${key}=${featureTag(f, key)}`; },
  name: (f) => featureTag(f, "name") ?? "",
  osm: ({ properties: p }) => `${p["@type"][0]}${p["@id"]}`,
  // (popularity, as names' flags: its QRank << 2, 0 none; empty, no ranks to read. The
  // build's "@pop" where it has it, #869.)
  flags: (f, { ranks }) => (ranks ? String(popOf(f, ranks) << 2) : ""),
  x: (f) => Math.round(pointFor(f)[0] * 1e7) || 0,
  y: (f) => Math.round(pointFor(f)[1] * 1e7) || 0,
  // (Not those the build or the reader put there: "@route", "@id". Most have none, apart.)
  tags: (f) => {
    const all = f.tags || f.properties;
    let ours = false;
    for (const k in all) if (k[0] === "@") { ours = true; break; }
    return JSON.stringify(ours ? Object.fromEntries(Object.entries(all).filter(([k]) => k[0] !== "@")) : all);
  },
  members: ({ properties: p }) => JSON.stringify((p["@members"] || []).map(([t, id, role]) => ({ osm: `${t[0]}${id}`, role: role || "" }))),
  parents: ({ properties: p }) => JSON.stringify((p["@parents"] || []).map((id) => `r${id}`)),
  junctions: ({ properties: p, geometry }) => JSON.stringify((p["@junctions"] || []).map(([index, id]) => ({ osm: `n${id}`, index, ...pointOf(geometry, index) }))),
  // (junctions' rows, junctions.js: [node id, lon, lat, is_end, forward, bearing] each.)
  arms: ({ properties: p, geometry }) => JSON.stringify(armsOf(p["@junctions"] || [], geometry).map((a) => [+a.node.slice(1), a.lon, a.lat, a.is_end, a.forward, a.bearing])),
  shape: (f) => (isShaped(f) ? jsonOf(f.geometry) : ""),
  shape_bin: (f) => (isShaped(f) ? binOf(f.geometry) : null),
  area: (f) => String(Math.round(sizeOf(f))),
};
// A feature's point: a shape's label point, as the build's for a feature that keeps no shape,
// #582: once its box's middle, outside an L-shaped park or a ring. Its own, "@point", where its
// shape was read for it after: the same with shape asked for or not.
function pointFor({ properties: p, geometry: g }) {
  const b = p["@bbox"];
  return p["@point"] || (g?.type === "Point" ? g.coordinates : (g && labelOf(g)) || (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0]));
}
export const poiRows = (features, q) => features.map((f) => Object.fromEntries(q.fields.map((k) => [k, POI_FIELDS[k](f, q)])));
// pois' size_m2: the best the map's data has, in m². The build's, for a huge shape (read
// apart: "@size", #856), so a row has it before its shape is read, and the same after;
// else an area's outline's own; else its box's (a line's); a node's, 0.
export function sizeOf(f) {
  const g = f.geometry, p = f.properties, size = featureTag(f, "@size") ?? p["@size"];
  if (size != null) return +size;
  if (g && /Polygon$/.test(g.type)) return geometryArea(g);
  const b = p["@bbox"];
  return b ? geometryArea({ type: "Polygon", coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] }) : 0;
}
const shapeJson = new WeakMap();
const jsonOf = (g) => { let j = shapeJson.get(g); if (j === undefined) shapeJson.set(g, (j = JSON.stringify(neat(g)))); return j; };
// The same, as shape_bin (shapebin.js, #814).
const shapeBin = new WeakMap();
const binOf = (g) => { let b = shapeBin.get(g); if (b === undefined) shapeBin.set(g, (b = toBin(g))); return b; };
// A shape's label point, kept the same way.
const shapeLabel = new WeakMap();
const labelOf = (g) => { let c = shapeLabel.get(g); if (c === undefined) shapeLabel.set(g, (c = labelPoint(g))); return c; };
// Features as a chunk of pois' rows, as names.js searchColumns gives them: a column at a time, no
// row made an object. (shape_bin: one Int32Array, where each row's starts, counted from the
// first's, n + 1 of them, then every row's.)
export function poiChunk(features, q) {
  const cols = {}, n = features.length;
  // (Shapes for later: every row's, not only those the map's data left unread, "@later":
  // a shape as text is most of a row's bytes, and making it, and its area, most of the
  // time, for rows SQLite mostly doesn't read the shape of, or keeps none of.)
  const later = q.later && n > 0 && q.fields.some((k) => LATER.has(k));
  for (const k of q.fields) {
    const of = later && LATER.has(k) ? () => (k === "shape_bin" ? null : "") : POI_FIELDS[k];
    if (k === "x" || k === "y") {
      if (cols[k]) continue;
      // (Both at once: a point is worked out, or looked up, once.)
      const x = (cols.x = new Int32Array(n)), y = (cols.y = new Int32Array(n));
      for (let i = 0; i < n; i++) { const c = pointFor(features[i]); x[i] = Math.round(c[0] * 1e7); y[i] = Math.round(c[1] * 1e7); }
      continue;
    }
    if (k === "shape_bin") {
      let size = n + 1;
      for (const f of features) size += of(f)?.length || 0;
      const col = (cols[k] = new Int32Array(size));
      let at = n + 1;
      for (let i = 0; i < n; i++) {
        col[i] = at - n - 1;
        const b = of(features[i]);
        // (Most are a few points: quicker one by one than set()'s call.)
        if (b?.length > 64) { col.set(b, at); at += b.length; } else if (b) for (let j = 0; j < b.length; j++) col[at++] = b[j];
      }
      col[n] = at - n - 1;
      continue;
    }
    const bytes = enc.encode(features.map((f) => of(f, q) ?? "").join("\u0001")), starts = new Int32Array(n + 1);
    for (let j = 0, i = 1; j < bytes.length; j++) if (bytes[j] === 1) starts[i++] = j + 1;
    starts[n] = bytes.length + 1;
    cols[k] = { bytes, starts };
  }
  if (!later) return { n, cols, from: 0 };
  cols.later = new Int32Array(n).fill(1);
  return { n, cols, from: 0, later: keepLater(features), features };
}

// osm_id(place) (#705): the place's id, found as within() finds it (the map's search: its
// first), with no outline read. None: null. (An id, tables.js answers itself.)
async function placeId({ placeId: place }) {
  const found = await placeCalled(place);
  return { osm: found?.osm ?? null };
}

// The place a search for a name finds first, or null; not one found by a word cut short
// (within(geom, 'Europe'): European Business School, a campus; js/shared/places.js cutShort):
// an error, saying what it would have been.
async function placeCalled(place) {
  const found = (await searchPlaces(place, { limit: 1, fetch: loggedRanges }))[0];
  if (found && cutShort(place, found)) throw new Error(`no place called "${place}" (the nearest name: ${describePlace(found)}). Its whole name, or its OSM id ('r62149')`);
  return found ?? null;
}

// A place's outline, for within(): by OSM id ("r2062153"), or the place a search for its
// name finds first (js/shared/places.js, as the map's own search: "Kitchener" is Ontario's).
// An id the boundaries don't have, a relation's: its own shape, from the map's data (#799:
// a park's, a lake's), if it's an area (a route has no inside).
async function outline({ place }) {
  const id = /^\s*([nwr]\d+)\s*$/i.exec(place)?.[1].toLowerCase();
  const found = id ? null : await placeCalled(place).catch((e) => { throw new Error(`within: ${e.message}`); });
  if (!id && !found) throw new Error(`within: no place called "${place}"`);
  let f = await boundaryOf(id || found.osm, { fetch: loggedRanges });
  if (!f?.geometry && id?.[0] === "r") f = await relationOutline(id);
  // (A way's, an area's: a park, a lake, a campus drawn as one closed way, #798.)
  if (!f?.geometry && id?.[0] === "w") f = await wayOutline(id);
  if (!f?.geometry) throw new Error(`within: no outline for "${place}"${found ? ` (${describePlace(found)})` : ""}${id ? ": only relations' and ways' ids, and nodes' only if they're places" : ""}`);
  const label = found ? describePlace(found) : `${f.properties?.name ?? id}`;
  return { outline: { osm: id || found.osm, label, geometry: f.geometry } };
}

// A relation's own shape, as an outline: its feature, or null (no such relation, or a
// build that can't look one up by id: a region's cut). One that isn't an area, an error.
async function relationOutline(id) {
  const fc = await readMap((g, signal) => (g.hasRelations ? g.relation(+id.slice(1), { shapes: true, signal }) : { features: [] }));
  const f = fc.features[0];
  if (!f) return null;
  if (/Polygon$/.test(f.geometry?.type)) return f;
  const p = f.properties, what = p.type === "route" || p.route ? "a route" : p.type ? `a ${p.type} relation` : "a relation";
  const lines = /LineString$/.test(f.geometry?.type) && p.type !== "route" && !p.route && /multipolygon|boundary/.test(p.type || "");
  throw new Error(`within: ${id} is ${what}${lines ? " whose members don't close" : ""}, not an area: for what meets it, intersects(shape, (select shape from pois where osm = '${id}'))`);
}

// A way's own shape, as an outline (#798: ways.bin), as relationOutline: null if there's no
// such way, or the build can't look one up; an error, one that isn't an area.
async function wayOutline(id) {
  const fc = await readMap((g, signal) => (g.hasWays ? g.byId("way", +id.slice(1), { shapes: true, signal }) : { features: [] }));
  const f = fc.features[0];
  if (!f) return null;
  if (/Polygon$/.test(f.geometry?.type)) return f;
  throw new Error(`within: ${id} is a line, not an area: for what meets it, intersects(shape, (select shape from pois where osm = '${id}'))`);
}

onmessage = async ({ data: m }) => {
  if (m.stop) { stopped = true; mapStop.abort(); return; }
  ({ port, ctrl, data } = m);
  data = new Uint8Array(m.data);
  ctrl = new Int32Array(m.ctrl);
  // (Its blocks decoded on other cores: js/goblin/namesdecode.js.)
  namesBase = m.base;
  names = m.base ? openNames(m.base, { fetch: keeps(logged), decode: decodePool() }) : null; // (null: none)
  goblinBase = m.goblin;
  port.onmessage = async ({ data: q }) => {
    if (q.next) return chunk();
    try {
      if (q.begin) { epoch++; spent = 0; held = 0; stopped = false; mapStop = new AbortController(); budget = q.budget ?? Infinity; timing = { searchMs: 0, encodeMs: 0 }; return answer({}); }
      if (q.timing) return answer({ timing });
      const t0 = performance.now();
      const res = q.towns ? await townsOf(q) : q.later != null && q.rows ? await laterRows(q) : q.crossUnder ? await crossUnder(q) : q.placeId != null ? await placeId(q) : q.place != null ? await outline(q) : q.rules ? await poisKept(q) : q.scan != null ? await more(q) : await search(q);
      timing.searchMs += performance.now() - t0;
      if (res.chunks) {
        const { chunks, fields, ...meta } = res, later = chunks[0]?.later;
        // (Kept again: a whole answer given again, poisKept's.)
        if (later && !laterBatches.has(later)) laterBatches.set(later, chunks[0].features);
        answerRows(later ? { ...meta, later } : meta, chunks, later ? [...fields, "later"] : fields);
      } else answer(res);
    } catch (e) {
      answer({ error: stopped ? "stopped" : String(e?.message || e) });
    }
  };
  // (With the data's provenance: its OSM source and the commit it was built from.)
  try { names = await names; postMessage({ ready: true, source: names?.index.source ?? null, built: names?.index.built ?? null }); } catch (e) { postMessage({ error: String(e?.message || e) }); }
};
