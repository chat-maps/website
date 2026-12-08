// Tests for js/persist.js and session-log restore. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSession, saveSession, clearSession, createSaver } from "../js/persist.js";
import { logEvent, snapshotLog, restoreLog, formatLog, clearLog } from "../js/sessionlog.js";

function memoryStorage({ quota = Infinity } = {}) {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      if (v.length > quota) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k) => m.delete(k),
    size: () => [...m.values()].reduce((n, v) => n + v.length, 0),
  };
}

const spec = {
  title: "KW", titleSet: true, places: ["Kitchener"], bbox: [-80.6, 43.4, -80.4, 43.5],
  layers: [{
    id: "L1", label: "schools", conceptId: "amenity/school", conceptName: "School", candidates: ["amenity/school"],
    tags: { amenity: "school" }, types: "nwr", guess: "",
    style: { color: "#2563eb", width: 2, dash: false, fill: true, labels: false, visible: true, routeColors: false, byFrequency: false, arrows: false, outline: true },
  }],
  pins: [{ lng: -80.49, lat: 43.45, label: "35 Dekay Street", note: "3 bed" }],
};

test("save and load round trip", () => {
  const st = memoryStorage();
  assert.equal(loadSession(st), null);
  saveSession({ spec, chat: [{ who: "user", text: "schools" }], view: { center: [-80.5, 43.45], zoom: 12 } }, st);
  const s = loadSession(st);
  assert.deepEqual(s.spec, spec);
  assert.deepEqual(s.chat, [{ who: "user", text: "schools" }]);
  assert.deepEqual(s.view, { center: [-80.5, 43.45], zoom: 12 });
  clearSession(st);
  assert.equal(loadSession(st), null);
});

test("corrupt or foreign data is ignored", () => {
  const st = memoryStorage();
  st.setItem("chat-map:session:v2", "{not json");
  assert.equal(loadSession(st), null);
  st.setItem("chat-map:session:v2", JSON.stringify({ map: { title: "no version" } }));
  assert.equal(loadSession(st), null);
  st.setItem("chat-map:session:v2", JSON.stringify({ map: { v: 99, layers: [] } }));
  assert.equal(loadSession(st), null); // from a newer app
  assert.equal(loadSession(null), null);
});

test("oversized sessions drop old log entries first, and quota errors don't throw", () => {
  const st = memoryStorage();
  const log = Array.from({ length: 200 }, (_, i) => ({ t: new Date().toISOString(), kind: "model", text: `#${i} ` + "x".repeat(20000) }));
  assert.equal(saveSession({ spec, chat: [{ who: "user", text: "keep me" }], log }, st), true);
  const s = loadSession(st);
  assert.ok(st.size() <= 2_000_000);
  assert.ok(s.log.length < 200 && s.log.length > 0);
  assert.match(s.log.at(-1).text, /^#199 /); // newest kept
  assert.deepEqual(s.chat, [{ who: "user", text: "keep me" }]);
  assert.equal(saveSession({ spec }, memoryStorage({ quota: 10 })), false);
});

test("createSaver debounces and flushes", async () => {
  const st = memoryStorage();
  let n = 0;
  const saver = createSaver(() => ({ spec: { ...spec, title: `v${++n}` } }), { delay: 20, storage: st });
  saver.schedule();
  saver.schedule();
  saver.schedule();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(n, 1);
  assert.equal(loadSession(st).spec.title, "v1");
  saver.flush();
  assert.equal(loadSession(st).spec.title, "v2");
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
