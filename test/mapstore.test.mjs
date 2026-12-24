// Tests for js/map/core/mapstore.js and session-log restore. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMapStore, memoryBackend, migrateLegacy } from "../js/map/core/mapstore.js";
import { newId, idTime } from "../js/map/core/ids.js";
import { toDoc } from "../js/map/core/mapdoc.js";
import { logEvent, snapshotLog, restoreLog, formatLog, clearLog } from "../js/map/core/sessionlog.js";

const spec = {
  title: "KW", titleSet: true, places: ["Kitchener"], bbox: [-80.6, 43.4, -80.4, 43.5],
  layers: [{
    id: "L1", label: "schools", conceptId: "amenity/school", conceptName: "School", candidates: ["amenity/school"],
    tags: { amenity: "school" }, types: "nwr", guess: "",
    style: { color: "#2563eb", width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: false, colorBy: "", arrows: false, outline: true },
  }],
  pins: [{ lng: -80.49, lat: 43.45, label: "35 Dekay Street", note: "3 bed" }],
};

function clock(t = Date.UTC(2026, 11, 9)) {
  const f = () => t;
  f.tick = (ms = 1000) => (t += ms);
  return f;
}

function memoryStorage(entries = {}) {
  const m = new Map(Object.entries(entries));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), has: (k) => m.has(k) };
}

test("save and get round trip, with times and revisions", async () => {
  const now = clock();
  const store = createMapStore(memoryBackend(), { now });
  const id = newId(now());
  assert.equal(await store.get(id), null);
  const meta = await store.save(id, { spec, area: "Kitchener", view: { center: [-80.5, 43.45], zoom: 12 }, chat: [{ who: "user", text: "schools" }], log: [] });
  assert.deepEqual(meta, { id, title: "KW", area: "Kitchener", created: idTime(id), updated: now(), rev: 1, where: [] });
  const m = await store.get(id);
  assert.deepEqual(m.spec, spec);
  assert.deepEqual(m.chat, [{ who: "user", text: "schools" }]);
  assert.deepEqual(m.view, { center: [-80.5, 43.45], zoom: 12 });
});

test("a view or log alone isn't a change; a spec or chat is", async () => {
  const now = clock();
  const store = createMapStore(memoryBackend(), { now });
  const id = newId(now());
  const first = await store.save(id, { spec, chat: [], log: [] });
  now.tick();
  const moved = await store.save(id, { view: { center: [0, 0], zoom: 3 }, log: [{ t: "x", kind: "app", text: "fetch" }] });
  assert.equal(moved.updated, first.updated);
  assert.equal(moved.rev, 1);
  now.tick();
  const talked = await store.save(id, { chat: [{ who: "user", text: "hi" }] });
  assert.equal(talked.updated, now());
  assert.equal(talked.rev, 1);
  const edited = await store.save(id, { spec: { ...spec, title: "KW 2" } });
  assert.equal(edited.rev, 2);
  assert.equal(edited.title, "KW 2");
  // Saving the chat alone keeps the log, and the log alone keeps the chat.
  const m = await store.get(id);
  assert.deepEqual(m.chat, [{ who: "user", text: "hi" }]);
  assert.equal(m.log.length, 1);
  assert.deepEqual(m.view, { center: [0, 0], zoom: 3 });
});

test("nothing is kept for a map that has never had a spec saved", async () => {
  const store = createMapStore(memoryBackend());
  const id = newId();
  await store.save(id, { view: { center: [0, 0], zoom: 3 }, log: [{ t: "x", kind: "app", text: "a" }] });
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.get(id), null);
});

test("list is most recently changed first; duplicate and remove", async () => {
  const now = clock();
  const store = createMapStore(memoryBackend(), { now });
  const a = newId(now());
  await store.save(a, { spec: { ...spec, title: "A" }, chat: [{ who: "user", text: "a" }] });
  now.tick();
  const b = newId(now());
  await store.save(b, { spec: { ...spec, title: "B" } });
  now.tick();
  await store.save(a, { spec: { ...spec, title: "A2" } });
  assert.deepEqual((await store.list()).map((m) => m.title), ["A2", "B"]);
  now.tick();
  const c = await store.duplicate(a);
  assert.notEqual(c, a);
  const copy = await store.get(c);
  assert.equal(copy.meta.title, "A2 (copy)");
  assert.equal(copy.spec.titleSet, true);
  assert.deepEqual(copy.chat, [{ who: "user", text: "a" }]);
  assert.deepEqual((await store.list()).map((m) => m.title), ["A2 (copy)", "A2", "B"]);
  await store.remove(a);
  assert.equal(await store.get(a), null);
  assert.deepEqual((await store.list()).map((m) => m.title), ["A2 (copy)", "B"]);
});

test("a map from a newer app reads as missing, not as a crash", async () => {
  const be = memoryBackend();
  const id = newId();
  await be.put("maps", { id, title: "future", area: "", created: 0, updated: 0, rev: 1, map: { v: 99, layers: [] } });
  const store = createMapStore(be);
  assert.equal(await store.get(id), null);
  assert.equal((await store.list()).length, 1);
});

test("the one map from earlier versions moves into the store once", async () => {
  const storage = memoryStorage({ "chat-map:session:v2": JSON.stringify({ map: toDoc(spec), chat: [{ who: "user", text: "schools" }], view: { center: [1, 2], zoom: 9 }, log: [] }) });
  const store = createMapStore(memoryBackend());
  const id = await migrateLegacy(store, { storage, area: (s) => s.places.join(", ") });
  assert.ok(id);
  assert.equal(storage.has("chat-map:session:v2"), false);
  const m = await store.get(id);
  assert.deepEqual(m.spec, spec);
  assert.equal(m.meta.area, "Kitchener");
  assert.deepEqual(m.view, { center: [1, 2], zoom: 9 });
  assert.equal(await migrateLegacy(store, { storage }), null);
  assert.equal((await store.list()).length, 1);
});

test("an unreadable old map is left alone", async () => {
  const storage = memoryStorage({ "chat-map:session:v2": JSON.stringify({ map: { v: 99 } }) });
  const store = createMapStore(memoryBackend());
  assert.equal(await migrateLegacy(store, { storage }), null);
  assert.equal(storage.has("chat-map:session:v2"), true);
  assert.equal(await migrateLegacy(createMapStore(memoryBackend()), { storage: null }), null);
});

test("session log entries survive a reload", () => {
  clearLog();
  logEvent("user", "before reload");
  const saved = snapshotLog();
  clearLog(); // the reload
  logEvent("app", "after reload");
  restoreLog(saved);
  const text = formatLog();
  assert.ok(text.indexOf("before reload") < text.indexOf("page reloaded") && text.indexOf("page reloaded") < text.indexOf("after reload"));
});

test("changedAgo", async () => {
  const { changedAgo } = await import("../js/map/core/mapstore.js");
  const now = Date.UTC(2026, 11, 9, 12);
  assert.equal(changedAgo(now - 5000, now), "just now");
  assert.equal(changedAgo(now - 5 * 60e3, now), "5 min ago");
  assert.equal(changedAgo(now - 3 * 3600e3, now), "3 h ago");
  assert.equal(changedAgo(now - 30 * 3600e3, now), "yesterday");
  assert.equal(changedAgo(now - 4 * 86400e3, now), "4 days ago");
  assert.equal(changedAgo(Date.UTC(2026, 9, 2, 12), now), "Oct 2");
  assert.equal(changedAgo(Date.UTC(2025, 9, 2, 12), now), "Oct 2, 2025");
});

test("a map's named places, for the maps list by place", async () => {
  const now = clock();
  const store = createMapStore(memoryBackend(), { now });
  const id = newId(now());
  const places = [{ osm: "r1", name: "Waterloo", context: "Ontario, Canada", bbox: [-80.6, 43.4, -80.4, 43.5] }, "near the lake", { osm: "r2", name: "Canada", bbox: [-141, 41, -52, 83] }];
  await store.save(id, { spec: { ...spec, places }, area: "Waterloo + Canada" });
  assert.deepEqual((await store.list())[0].where, [{ name: "Waterloo", context: "Ontario, Canada" }, { name: "Canada" }]);
});

test("a thumbnail is kept with the map, in the list, without counting as a change", async () => {
  const now = clock();
  const store = createMapStore(memoryBackend(), { now });
  const id = newId(now());
  await store.save(id, { thumb: "data:image/webp;base64,AAAA" });
  assert.deepEqual(await store.list(), []); // nothing kept until there's a map
  const first = await store.save(id, { spec, area: "Kitchener" });
  now.tick();
  const later = await store.save(id, { thumb: "data:image/webp;base64,BBBB" });
  assert.equal(later.updated, first.updated);
  assert.equal(later.rev, first.rev);
  assert.equal((await store.list())[0].thumb, "data:image/webp;base64,BBBB");
});
