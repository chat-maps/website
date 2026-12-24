// Your maps, kept in this browser. Each map has an id (js/map/core/ids.js) and two
// records: the map itself (its document, js/map/core/mapdoc.js, plus title, area,
// view, times and a revision) and its talk (the chat and session log). They
// are apart so the map can one day be uploaded without the chat.
//
// The rest of the app only sees list / get / save / remove, so where the maps
// live can change (IndexedDB now; a server, or a synced cache, later).
// Backends: IndexedDB in the browser, memory in tests or where storage is
// blocked.

import { toDoc, fromDoc } from "./mapdoc.js";
import { newId, idTime } from "./ids.js";

const MAX_CHAT = 200;
const MAX_LOG = 2000;

/**
 * @typedef {{ id: string, title: string, area: string, created: number, updated: number, rev: number, where: { name: string, context?: string }[], thumb?: string }} MapMeta
 * @typedef {{ get(store, id): Promise<object|undefined>, all(store): Promise<object[]>, put(store, rec): Promise<void>, delete(store, id): Promise<void>, durable: boolean }} Backend
 */

// (where: the map's named places, for the maps list's "By place".)
// (thumb: a small picture of the map as last seen, a data: URL, for the maps list.)
const metaOf = ({ id, title, area, created, updated, rev, map, thumb }) => ({ id, title, area, created, updated, rev, where: whereOf(map), ...(thumb ? { thumb } : {}) });
const whereOf = (doc) => (Array.isArray(doc?.places) ? doc.places : []).filter((p) => p && typeof p.name === "string").map(({ name, context }) => ({ name, ...(context ? { context } : {}) }));

/**
 * The store over a backend.
 * save() starts its writes before it returns (no await before them), so a
 * save from a pagehide handler still lands.
 */
export function createMapStore(backend, { now = Date.now } = {}) {
  const known = new Map(); // id -> the map record last read or written
  const talks = new Map(); // id -> its talk record, likewise

  return {
    /** Kept across reloads? (false: storage blocked, maps last until the tab closes) */
    durable: backend.durable,

    /** @returns {Promise<MapMeta[]>} most recently changed first */
    async list() {
      const recs = await backend.all("maps");
      for (const r of recs) known.set(r.id, r);
      return recs.map(metaOf).sort((a, b) => b.updated - a.updated || (a.id < b.id ? 1 : -1));
    },

    /** @returns {Promise<{ meta: MapMeta, spec: object, view?: object, chat: object[], log: object[] } | null>} null: no such map, or one from a newer app */
    async get(id) {
      const [rec, talk] = await Promise.all([backend.get("maps", id), backend.get("talk", id)]);
      if (!rec) return null;
      known.set(id, rec);
      talks.set(id, talk || { id, chat: [], log: [] });
      let spec;
      try {
        spec = fromDoc(rec.map);
      } catch {
        return null;
      }
      return { meta: metaOf(rec), spec, view: rec.view, chat: talk?.chat || [], log: talk?.log || [] };
    },

    /**
     * Save what's given; leave out what hasn't changed. A new spec or chat
     * counts as a change (updated, and a new revision for a new spec); a
     * view, log or thumbnail alone doesn't.
     * @param {string} id
     * @param {{ spec?: object, area?: string, view?: object, chat?: object[], log?: object[], thumb?: string }} parts
     * @returns {Promise<MapMeta>}
     */
    save(id, { spec, area, view, chat, log, thumb }) {
      const t = now();
      const had = known.get(id) || { id, title: "", area: "", created: idTime(id), updated: t, rev: 0 };
      const rec = { ...had };
      if (spec) Object.assign(rec, { map: toDoc(spec), title: spec.title || "", rev: had.rev + 1, updated: t });
      if (area !== undefined) rec.area = area;
      if (view) rec.view = view;
      if (thumb) rec.thumb = thumb;
      if (chat) rec.updated = t;
      const writes = [];
      if (!rec.map) return Promise.resolve(metaOf(rec)); // nothing to keep until there's a map
      known.set(id, rec);
      if (spec || area !== undefined || view || chat || thumb) writes.push(backend.put("maps", rec));
      if (chat || log) {
        const was = talks.get(id) || { id, chat: [], log: [] };
        const talk = { id, chat: chat ? chat.slice(-MAX_CHAT) : was.chat, log: log ? log.slice(-MAX_LOG) : was.log };
        talks.set(id, talk);
        writes.push(backend.put("talk", talk));
      }
      return Promise.all(writes).then(() => metaOf(rec));
    },

    /** A copy under a new id, titled "… (copy)". @returns {Promise<string|null>} its id */
    async duplicate(id) {
      const m = await this.get(id);
      if (!m) return null;
      const copy = newId(now());
      const spec = { ...m.spec, title: `${m.meta.title || "Untitled map"} (copy)`, titleSet: true };
      await this.save(copy, { spec, area: m.meta.area, view: m.view, chat: m.chat, log: m.log });
      return copy;
    },

    async remove(id) {
      known.delete(id);
      talks.delete(id);
      await Promise.all([backend.delete("maps", id), backend.delete("talk", id)]);
    },
  };
}

/** A backend in memory: for tests, and where IndexedDB can't be used. */
export function memoryBackend() {
  const stores = { maps: new Map(), talk: new Map() };
  const copy = (x) => (x === undefined ? x : structuredClone(x));
  return {
    durable: false,
    async get(s, id) { return copy(stores[s].get(id)); },
    async all(s) { return [...stores[s].values()].map(copy); },
    put(s, rec) { stores[s].set(rec.id, copy(rec)); return Promise.resolve(); },
    async delete(s, id) { stores[s].delete(id); },
  };
}

/** IndexedDB, database "chat-map". Rejects if it can't be opened. */
export function indexedDBBackend(name = "chat-map", idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) return reject(new Error("no IndexedDB"));
    const req = idb.open(name, 1);
    req.onupgradeneeded = () => {
      for (const s of ["maps", "talk"]) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: "id" });
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
    req.onsuccess = () => {
      const db = req.result;
      const run = (s, mode, f) => new Promise((ok, fail) => {
        const tx = db.transaction(s, mode);
        const r = f(tx.objectStore(s));
        tx.oncomplete = () => ok(r?.result);
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error || new Error("aborted"));
      });
      resolve({
        durable: true,
        get: (s, id) => run(s, "readonly", (st) => st.get(id)),
        all: (s) => run(s, "readonly", (st) => st.getAll()),
        put: (s, rec) => run(s, "readwrite", (st) => { st.put(rec); }),
        delete: (s, id) => run(s, "readwrite", (st) => { st.delete(id); }),
      });
    };
  });
}

/** The store: IndexedDB if it opens, else memory (maps then last until the tab closes). */
export async function openMapStore() {
  try {
    return createMapStore(await indexedDBBackend());
  } catch {
    return createMapStore(memoryBackend());
  }
}

// ---------- the one map from before there were many ----------
const LEGACY_KEY = "chat-map:session:v2";
const localStore = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/**
 * Move the map saved by earlier versions (one map, in localStorage) into the
 * store, as a map of its own, and remove the old copy once it's saved.
 * @returns {Promise<string|null>} the new map's id, or null if there was none
 */
export async function migrateLegacy(store, { storage = localStore(), area = () => "", now = Date.now } = {}) {
  let raw;
  try {
    raw = storage?.getItem(LEGACY_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let s, spec;
  try {
    s = JSON.parse(raw);
    spec = fromDoc(s.map);
  } catch {
    return null; // unreadable, or from a newer app: leave it be
  }
  const id = newId(now());
  await store.save(id, { spec, area: area(spec), view: s.view, chat: Array.isArray(s.chat) ? s.chat : [], log: Array.isArray(s.log) ? s.log : [] });
  try {
    storage.removeItem(LEGACY_KEY);
  } catch {
    // ignore: it would only be moved again, as a second copy
  }
  return id;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", else a date. */
export function changedAgo(t, now = Date.now()) {
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
  const d = new Date(t);
  return d.toLocaleDateString("en", { day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });
}
