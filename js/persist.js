// Keeps the work in progress (the map, chat, map view, session log) in
// localStorage so a reload doesn't lose it. Storage is injectable for tests.
// The map is saved as a document (js/mapdoc.js), so it survives app changes.

import { toDoc, fromDoc } from "./mapdoc.js";

const KEY = "chat-map:session:v2";
const MAX_CHAT = 200;
const MAX_BYTES = 2_000_000; // stay well inside the ~5 MB localStorage quota

const defaultStorage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage blocked (e.g. some privacy settings)
  }
};

/**
 * Saved session, or null if there is none or it's unreadable (including a
 * map saved by a newer version of the app).
 * @returns {{ spec: object, chat: {who: string, text: string}[], view?: {center: number[], zoom: number}, log?: object[] } | null}
 */
export function loadSession(storage = defaultStorage()) {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s?.map || typeof s.map !== "object") return null;
    return { spec: fromDoc(s.map), chat: Array.isArray(s.chat) ? s.chat : [], view: s.view, log: Array.isArray(s.log) ? s.log : [] };
  } catch {
    return null;
  }
}

/** Save now. Drops the oldest log entries, then chat, if over the size budget. */
export function saveSession({ spec, chat = [], view, log = [] }, storage = defaultStorage()) {
  if (!storage) return false;
  const data = { map: toDoc(spec), chat: chat.slice(-MAX_CHAT), view, log: log.slice() };
  let json = JSON.stringify(data);
  while (json.length > MAX_BYTES && (data.log.length || data.chat.length)) {
    if (data.log.length) data.log.splice(0, Math.ceil(data.log.length / 4));
    else data.chat.splice(0, Math.ceil(data.chat.length / 4));
    json = JSON.stringify(data);
  }
  try {
    storage.setItem(KEY, json);
    return true;
  } catch {
    return false; // quota exceeded or storage blocked: keep working unsaved
  }
}

export function clearSession(storage = defaultStorage()) {
  try {
    storage?.removeItem(KEY);
  } catch {
    // ignore
  }
}

/** Debounced saver: call schedule() as often as you like; flush() saves now. */
export function createSaver(getSession, { delay = 400, storage } = {}) {
  let timer = null;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    saveSession(getSession(), storage ?? defaultStorage());
  };
  return {
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
  };
}
