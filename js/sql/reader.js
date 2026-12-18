// The worker that reads the name index (js/goblin/names.js, async), for db.js's virtual
// table, which waits for it on shared memory: one answer at a time, as JSON, in chunks
// the size of the shared buffer.
import { openNames } from "../goblin/names.js";
import { searchPlaces, describePlace } from "../core/places.js";
import { boundaryOf } from "../core/boundaries.js";
import { rangeFetch } from "../core/rangefetch.js";

let names, port, ctrl, data, pending = null, sent = 0;
// Every request, to the page's log.
const logged = (url, init) => counted(fetch, url, init);
// (Places' files a range at its own address: js/core/rangefetch.js.)
const loggedRanges = (url, init) => counted(rangeFetch, url, init);
async function counted(fetchFn, url, init) {
  const t0 = performance.now();
  const res = await fetchFn(url, init);
  const range = init?.headers?.Range || "";
  const len = Number(res.headers.get("content-length")) || 0;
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
// touches (every area, with none), all of them (no block limit: a read budget is to come).
async function search({ table, prefix, bbox }) {
  const all = names.index.areas || [{ id: "", box: [-180, -90, 180, 90] }];
  const ids = all.filter(({ box: [w, s, e, n] }) => !bbox || (w <= bbox[2] && e >= bbox[0] && s <= bbox[3] && n >= bbox[1])).map((a) => a.id);
  const found = await Promise.all(ids.map(async (id) => (await names.search(table, prefix, { area: id, maxBlocks: Infinity })).rows.map((r) => ({ area: id, ...r }))));
  return { rows: found.flat(), areas: ids.length };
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
      answer(q.place != null ? await outline(q) : await search(q));
    } catch (e) {
      answer({ error: String(e?.message || e) });
    }
  };
  try { names = await names; postMessage({ ready: true }); } catch (e) { postMessage({ error: String(e?.message || e) }); }
};
