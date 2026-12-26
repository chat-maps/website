// SPDX-License-Identifier: AGPL-3.0-only
// The goblin sidecar's reader (js/goblin/index.js) in a worker, as js/map/core/gobworker.js
// is the GOB's, so reading and decoding its tiles doesn't hold up the page.
// js/map/core/data.js sends { id, op, ... } and gets back { id, result }, { id, error }
// or, while a query runs, { id, progress }. (Many features: some { id, part } before the
// result, js/shared/pause.js postInParts.)
//   open {url, bust}  -> { info, extent }
//   tileCount {bbox}  -> how many tiles the box needs
//   tileBytes {bbox}  -> how many bytes reading every theme of those tiles takes
//   queryBytes {bbox, filter} -> how many a query would read (its plan, js/goblin/index.js)
//   queryPlan {bbox, filter} -> the same, and by theme: { bytes, themes }
//   query {q}         -> a FeatureCollection with stats; q.filter names the test
//                        (js/shared/filters.js makeFilter); with q.area, only what's in it;
//                        with q.brief (tags), { brief, stats }: js/shared/brief.js;
//                        with q.waitArea, a layer's: once `area` comes, only those in it,
//                        each line with its parts in and out (_split, #1145): { ..., inArea,
//                        read (how many before) }. (Not with building relations: the page
//                        makes them outlines first, js/map/core/buildingrels.js, and keeps.)
//                        Then, after it, { id, joins }: the layer's pieces joined, as the page
//                        will clip them (js/shared/joined.js joinsOf), and measured
//                        (js/shared/measure.js measuresOf, as joins.measures), or null.
//   area {area}       -> the area query `id` waits for (null: none); no reply
//   shapes {refs}     -> the whole shapes of features a query gave as coarse outlines
//                        (coarseShapes, #905): { shapes: { "relation/123": geometry }, of
//                        those it has, stats: { reads } }
//   prefetch {bbox}   -> reads ahead what a query in the box will need first; no reply
//   cancel            -> stop query `id`

import "../shared/provenance.js";
import { openGoblin, shapesAnswer } from "./index.js";
import { hintsOf } from "./themes.js";
import { filterFor } from "../shared/filters.js";
import { keepInArea, featureInArea, splitParts, clipped } from "../shared/area.js";
import { joinsOf } from "../shared/joined.js";
import { measuresOf } from "../shared/measure.js";
import { planned, plannedBy, sized } from "./plan.js";
import { postInParts } from "../shared/pause.js";
import { toBrief, briefBuffers } from "../shared/brief.js";

// (Room for every read's timing: it says which came from the browser's cache.)
globalThis.performance?.setResourceTimingBufferSize?.(20000);
let goblinPromise = null;
const running = new Map(); // id -> AbortController
// (A query's features with a coarse outline (#905), by "type/id": the reader's own, which
// shapesFor knows; the page's are copies. Until their shapes are asked for.)
const coarse = new Map();
// The areas queries wait for (q.waitArea), by id: what came, or who's waiting.
const areas = new Map(); // id -> { area } | { resolve }
const areaFor = (id, signal) => new Promise((resolve, reject) => {
  const had = areas.get(id);
  if (had && "area" in had) return resolve(had.area);
  areas.set(id, { resolve });
  signal.addEventListener("abort", () => reject(signal.reason ?? new DOMException("cancelled", "AbortError")), { once: true });
});

// A layer kept to its area as it's read (#1145): each feature tested once its shape is set
// (js/goblin/index.js onShape), or once the area comes, if after; kept(features): those in
// it, in their order, each line's parts in and out on it as _split (js/shared/area.js
// splitParts, takeSplits) — as featureInArea and markSplits would, after.
function keeper() {
  let within, waiting = [];
  const parts = new Map(); // feature -> its parts (undefined: not a line), if it's in the area
  const test = (f) => { if (featureInArea(f, within)) parts.set(f, splitParts(f.geometry, within)); };
  return {
    onShape: (f) => (within === undefined ? waiting.push(f) : within && test(f)),
    set: (area) => { within = area ?? null; if (within) for (const f of waiting) test(f); waiting = null; },
    kept: (features) => features.filter((f) => {
      if (!parts.has(f)) return false;
      const p = parts.get(f);
      if (p !== undefined) f._split = p;
      return true;
    }),
  };
}

self.onmessage = async ({ data: m }) => {
  if (m.op === "cancel") return running.get(m.id)?.abort();
  if (m.op === "area") {
    const had = areas.get(m.id);
    if (had?.resolve) had.resolve(m.area);
    else areas.set(m.id, { area: m.area });
    return;
  }
  if (m.op === "prefetch") return goblinPromise?.then((g) => g.prefetch(m.bbox), () => {});
  try {
    if (m.op === "open") goblinPromise ||= openGoblin(m.url, { bust: m.bust, ...(m.columns !== undefined && { columns: m.columns }), ...(m.kinds !== undefined && { kinds: m.kinds }), ...(m.choose !== undefined && { choose: m.choose }) }).catch((err) => { goblinPromise = null; throw err; });
    const goblin = await goblinPromise;
    let result, buffers = [], after = null;
    if (m.op === "open") result = { info: goblin.info, extent: goblin.extent };
    else if (m.op === "tileCount") result = (await goblin.tilesFor(m.bbox)).length;
    else if (m.op === "tileBytes") result = await goblin.tileBytes(m.bbox);
    else if (m.op === "queryBytes") result = await planned(goblin, m.bbox, m.filter);
    else if (m.op === "queryPlan") result = await plannedBy(goblin, m.bbox, m.filter);
    else if (m.op === "size") result = await sized(goblin, m.bbox, m.filters, m.over);
    else if (m.op === "query") {
      const abort = new AbortController();
      running.set(m.id, abort);
      const onProgress = (progress) => self.postMessage({ id: m.id, progress });
      const { filter, area, brief, waitArea, ...q } = m.q;
      // (waitArea: each feature kept to the area, and its lines split, as it's read, keeper.)
      const keep = waitArea ? keeper() : null;
      const areaComes = keep && areaFor(m.id, abort.signal);
      areaComes?.then(keep.set, () => {});
      const fc = await goblin.query({ ...q, filter: filterFor(filter), ...hintsOf(filter), onProgress, ...(keep && { onShape: keep.onShape }), signal: abort.signal });
      // (What each query read, for tools/goblin/profile.cjs.)
      console.debug(`goblin query ${JSON.stringify(filter).slice(0, 80)}: ${fc.stats.tiles} tiles, themes ${(fc.stats.themes >>> 0).toString(2).padStart(7, "0").split("").reverse().join("")}, ${(fc.stats.downloaded / 1e6).toFixed(2)} MB downloaded`);
      for (const f of fc.features) if (f.properties["@coarse"] !== undefined && !f.properties["@cut"]) coarse.set(`${f.properties["@type"]}/${f.properties["@id"]}`, f);
      if (waitArea) {
        const within = await areaComes;
        const buildingRels = fc.features.some((f) => f.properties["@type"] === "relation" && f.properties.type === "building");
        result = within && !buildingRels ? { ...fc, features: keep.kept(fc.features), inArea: true, read: fc.features.length } : fc;
        // (Joined once they're sent, while the page runs the layer's plugins: on copies, as
        // joinPieces sets properties, cut as clipSteps will, js/shared/area.js clipped.)
        const kept = result.inArea ? result.features : null;
        after = () => {
          const pieces = kept && kept.flatMap((f) => clipped({ ...f, properties: { ...f.properties } }, f._split));
          const joins = pieces && joinsOf(pieces);
          if (joins) joins.measures = measuresOf(pieces); // (by their joins: after them)
          self.postMessage({ id: m.id, joins });
        };
      } else result = keepInArea(fc, area);
      if (brief) {
        result = { brief: toBrief(result.features, brief), stats: result.stats };
        buffers = briefBuffers(result.brief);
      }
    } else if (m.op === "shapes") {
      const fs = m.refs.map((r) => coarse.get(r)).filter(Boolean);
      result = shapesAnswer(fs, coarse, (await goblin.shapesFor(fs)).stats);
    } else if (m.op === "warm") {
      // A query read ahead (js/map/core/data.js warmLayer): what it reads and keeps is the
      // cache's, for the same query soon after. Its answer isn't sent, only its reads.
      const fc = await goblin.query({ ...m.q, filter: filterFor(m.q.filter), ...hintsOf(m.q.filter) });
      result = { stats: { reads: fc.stats.reads } };
    } else throw new Error(`unknown op ${m.op}`);
    postInParts((msg, b) => self.postMessage(msg, b), m.id, result, buffers);
    after?.();
  } catch (err) {
    self.postMessage({ id: m.id, error: { name: err.name, message: err.message } });
    if (m.q?.waitArea) self.postMessage({ id: m.id, joins: null });
  } finally {
    running.delete(m.id);
    areas.delete(m.id);
  }
};
