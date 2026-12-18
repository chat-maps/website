// The worker that reads the name index (js/goblin/names.js, async), for db.js's virtual
// table, which waits for it on shared memory: one answer at a time, as JSON, in chunks
// the size of the shared buffer.
import { openNames } from "../goblin/names.js";
import { searchPlaces, describePlace } from "../core/places.js";
import { boundaryOf } from "../core/boundaries.js";
import { rangeFetch } from "../core/rangefetch.js";

let names, port, ctrl, data, pending = null, sent = 0;
// Every request, to the page's log.
// A query's read budget (bytes from the network; a read answered from what's read
// already is free): db.js says each query's ({ begin, budget }). A read is checked
// against it between batches, so may end a batch past it.
let spent = 0, budget = Infinity;
const mb = (b) => (b < 1048576 ? `${Math.round(b / 1024)} kB` : `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`);
function withinBudget() {
  if (spent > budget) throw new Error(`over budget: this query has read ${mb(spent)}, over its ${mb(budget)} budget`);
}
const logged = (url, init) => counted(fetch, url, init);
// (Places' files a range at its own address: js/core/rangefetch.js.)
const loggedRanges = (url, init) => counted(rangeFetch, url, init);
async function counted(fetchFn, url, init) {
  const t0 = performance.now();
  const res = await fetchFn(url, init);
  const range = init?.headers?.Range || "";
  const len = Number(res.headers.get("content-length")) || 0;
  spent += len;
  postMessage({ request: { url: String(url), range, bytes: len, ms: performance.now() - t0 } });
  return res;
}
function chunk() {
  const n = Math.min(data.length, pending.length - sent);
  data.set(pending.subarray(sent, sent + n));
  sent += n;
  Atomics.store(ctrl, 1, n);
  Atomics.store(ctrl, 2, sent < pending.length ? 1 : 0);
  Atomics.store(ctrl, 0, 1);
  Atomics.notify(ctrl, 0);
}
function answer(msg) { pending = new TextEncoder().encode(JSON.stringify(msg)); sent = 0; chunk(); }

// A table's rows whose key starts with `prefix`, in every area `bbox` ([w, s, e, n])
// touches (every area, with none), a batch at a time, for a table to read only as far as
// SQLite asks: first two blocks of the first area, then that area's rest and the next,
// then twice as many areas at a time (read side by side). A first batch says the scan's
// id, for the next: { scan }. (No block limit: a read budget is to come.)
const scans = new Map();
let lastScan = 0;
async function search({ table, prefix, bbox }) {
  const all = names.index.areas || [{ id: "", box: [-180, -90, 180, 90] }];
  const ids = all.filter(({ box: [w, s, e, n] }) => !bbox || (w <= bbox[2] && e >= bbox[0] && s <= bbox[3] && n >= bbox[1])).map((a) => a.id);
  const scan = { id: ++lastScan, table, prefix, ids, at: 0, skip: 0, group: 1, from: spent };
  scans.set(scan.id, scan);
  for (const old of scans.keys()) if (scans.size > 64) scans.delete(old); // (the oldest, unfinished)
  if (!ids.length) return finish(scan, []);
  withinBudget();
  const first = await names.search(table, prefix, { area: ids[0], maxBlocks: 2, partial: true });
  withinBudget();
  scan.skip = first.rows.length;
  if (!first.more) { scan.at = 1; scan.skip = 0; }
  return finish(scan, first.rows.map((r) => ({ area: ids[0], ...r })));
}
async function more({ scan: id }) {
  const scan = scans.get(id);
  if (!scan) throw new Error("the index: that read is over");
  withinBudget();
  // (No more areas side by side than, at what an area has cost so far, the budget left
  // pays for: so a batch doesn't run far past it.)
  const perArea = (spent - scan.from) / Math.max(1, scan.at + (scan.skip ? 0.5 : 0));
  const affords = perArea > 0 && budget < Infinity ? Math.max(1, Math.floor((budget - spent) / perArea)) : Infinity;
  const group = scan.ids.slice(scan.at, scan.at + Math.min(scan.group, affords));
  const found = await Promise.all(group.map(async (area, i) => (await names.search(scan.table, scan.prefix, { area, maxBlocks: Infinity })).rows.slice(i ? 0 : scan.skip).map((r) => ({ area, ...r }))));
  withinBudget();
  scan.at += group.length;
  scan.skip = 0;
  scan.group *= 2;
  return finish(scan, found.flat());
}
function finish(scan, rows) {
  const done = scan.at >= scan.ids.length;
  if (done) scans.delete(scan.id);
  return { scan: scan.id, rows, done, areas: scan.ids.length, read: Math.min(scan.at + (scan.skip ? 1 : 0), scan.ids.length) };
}

// A place's outline, for within(): by OSM id ("r2062153"), or the place a search for its
// name finds first (js/core/places.js, as the map's own search: "Kitchener" is Ontario's).
async function outline({ place }) {
  const id = /^\s*([nwr]\d+)\s*$/i.exec(place)?.[1].toLowerCase();
  const found = id ? null : (await searchPlaces(place, { limit: 1, fetch: loggedRanges }))[0];
  if (!id && !found) throw new Error(`within: no place called "${place}"`);
  const f = await boundaryOf(id || found.osm, { fetch: loggedRanges });
  if (!f?.geometry) throw new Error(`within: no outline for "${place}"${found ? ` (${describePlace(found)})` : ""}`);
  const label = found ? describePlace(found) : `${f.properties?.name ?? id}`;
  return { outline: { osm: id || found.osm, label, geometry: f.geometry } };
}

onmessage = async ({ data: m }) => {
  ({ port, ctrl, data } = m);
  data = new Uint8Array(m.data);
  ctrl = new Int32Array(m.ctrl);
  names = openNames(m.base, { fetch: logged });
  port.onmessage = async ({ data: q }) => {
    if (q.next) return chunk();
    try {
      if (q.begin) { spent = 0; budget = q.budget ?? Infinity; return answer({}); }
      answer(q.place != null ? await outline(q) : q.scan != null ? await more(q) : await search(q));
    } catch (e) {
      answer({ error: String(e?.message || e) });
    }
  };
  try { names = await names; postMessage({ ready: true }); } catch (e) { postMessage({ error: String(e?.message || e) }); }
};
