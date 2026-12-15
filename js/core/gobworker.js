// The GOB reader (js/gob/) in a worker, so decoding tiles doesn't freeze
// the page. js/core/data.js sends { id, op, ... } and gets back { id, result },
// { id, error } or, while a query runs, { id, progress }.
//   open {fresh}   -> the archive's info (fresh: after a newer build went live)
//   tileCount {bbox} -> how many tiles the box needs
//   tileBytes {bbox} -> how many bytes (compressed) those tiles are
//   query {q}      -> a FeatureCollection with stats; q.filter names the test
//                     (js/core/filters.js makeFilter); with q.area, only what's in it
//   cancel         -> stop query `id`
//   requests {since} -> its requests since then (js/core/perf.js, for ?perf=1)

import { openGob, DEFAULT_GOB_URL, GobChangedError } from "../gob/index.js";
import { cacheStore } from "./tilestore.js";
import { makeFilter } from "./filters.js";
import { keepInArea } from "./area.js";
import { requestsSince } from "./perf.js";

globalThis.performance?.setResourceTimingBufferSize?.(20000);

const store = cacheStore();
let gobPromise = null;
const running = new Map(); // id -> AbortController

const open = (fresh) => {
  if (fresh) gobPromise = null;
  gobPromise ||= openGob(DEFAULT_GOB_URL, { store }).then(
    (gob) => {
      store?.prune(gob.info.guid).catch(() => {});
      return gob;
    },
    (err) => {
      gobPromise = null;
      throw err;
    },
  );
  return gobPromise;
};

self.onmessage = async ({ data: m }) => {
  if (m.op === "cancel") return running.get(m.id)?.abort();
  if (m.op === "requests") return self.postMessage({ id: m.id, result: requestsSince(m.since) });
  try {
    const gob = await open(m.op === "open" && m.fresh);
    let result;
    if (m.op === "open") result = gob.info;
    else if (m.op === "tileCount") result = gob.tilesFor(m.bbox).length;
    else if (m.op === "tileBytes") result = gob.tilesFor(m.bbox).reduce((n, t) => n + t.bytes, 0);
    else if (m.op === "query") {
      const abort = new AbortController();
      running.set(m.id, abort);
      const onProgress = (progress) => self.postMessage({ id: m.id, progress });
      const { filter, area, ...q } = m.q;
      result = keepInArea(await gob.query({ ...q, filter: makeFilter(filter), onProgress, signal: abort.signal }), area);
    } else throw new Error(`unknown op ${m.op}`);
    self.postMessage({ id: m.id, result });
  } catch (err) {
    self.postMessage({ id: m.id, error: { name: err.name, message: err.message, changed: err instanceof GobChangedError } });
  } finally {
    running.delete(m.id);
  }
};
