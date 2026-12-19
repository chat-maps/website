// SPDX-License-Identifier: AGPL-3.0-only
// osmfiddle's runner (#423): a fiddle's code, run in this worker with the planet
// (js/osm/index.js) as `osm`, so a slow query or a loop doesn't freeze the page, and
// Stop is ending the worker. The page sends { code, builds, inputs }; this sends back
//   { log: [text…] }  { show: { name, data, color?, colorBy?, label? } }  { progress: text }
//   { input: { label, value } }  { chart: { title, rows: [[label, value]…] } }
//   { done: { result, ms, traffic } }  { error: { message, stack } }
// (A prototype: a worker of the site's, not yet a sandbox apart from it.)

import { openPlanet } from "../osm/index.js";

let opened = null;
const post = (m) => self.postMessage(m);
const BUDGET = { bytes: 50e6 }; // a query's default: past it, an error saying how much

// What a value shows as in the log.
const text = (v) => {
  if (typeof v === "string") return v;
  if (v?.type === "FeatureCollection") return `FeatureCollection: ${v.features.length} features`;
  try { return JSON.stringify(v, null, 1).slice(0, 2000); } catch { return String(v); }
};
// What a result is, for the page: features to draw, rows for a table, or a value.
const asResult = (v) => {
  if (v?.type === "FeatureCollection") return { features: { type: "FeatureCollection", features: v.features } };
  if (Array.isArray(v) && v.length && v.every((x) => x?.type === "Feature")) return { features: { type: "FeatureCollection", features: v } };
  if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) return { rows: v.slice(0, 1000) };
  return { value: v === undefined ? undefined : JSON.parse(JSON.stringify(v ?? null)) };
};

self.onmessage = async ({ data: m }) => {
  const t0 = performance.now();
  try {
    opened ||= openPlanet(m.builds).catch((err) => { opened = null; throw err; });
    const planet = await opened;
    // The planet, with each query's progress said, and a budget unless it has one.
    const osm = {
      ...planet,
      features: (q) => planet.features({
        budget: BUDGET,
        ...q,
        onProgress: (p) => { post({ progress: `${p.done ?? "?"}/${p.total ?? "?"} tiles, ${((p.bytes ?? 0) / 1e6).toFixed(1)} MB` }); q.onProgress?.(p); },
      }),
    };
    const log = (...a) => post({ log: a.map(text) });
    const shown = new Set(); // (returned as well as shown: drawn once)
    const show = (fs, o = {}) => {
      shown.add(fs);
      // (None is still features: "the Second Cups in Kitchener".)
      const r = Array.isArray(fs) && !fs.length ? { features: { type: "FeatureCollection", features: [] } } : asResult(fs);
      if (!r.features) throw new Error("show: give it features (a FeatureCollection or a list of them)");
      post({ show: { name: o.name || null, color: o.color || null, colorBy: o.colorBy || null, label: o.label || null, data: r.features } });
      return fs;
    };
    // A box on the page, with what's typed in it (or `value` until something is): a number
    // if `value` is one.
    const asked = new Set();
    const input = (label, value = "") => {
      label = String(label);
      if (asked.has(label)) throw new Error(`input: "${label}" asked twice`);
      asked.add(label);
      const typed = m.inputs?.[label];
      const v = typed === undefined || typed === "" ? value : typeof value === "number" && Number.isFinite(+typed) ? +typed : typed;
      post({ input: { label, value: v } });
      return v;
    };
    // Bars, below the code: rows as [label, value] pairs, or objects with `label` and `value`
    // keys (or the ones named).
    const chart = (rows, o = {}) => {
      const lk = o.label || "label", vk = o.value || "value";
      const pairs = [...(rows instanceof Map ? rows : rows || [])].map((r) => (Array.isArray(r) ? r : [r?.[lk], r?.[vk]])).map(([l, v]) => [String(l), +v]).filter(([, v]) => Number.isFinite(v));
      if (!pairs.length) throw new Error("chart: give it rows: [[label, value], …] or [{ label, value }, …]");
      post({ chart: { title: o.title || null, color: o.color || null, max: +o.max || null, rows: pairs.slice(0, 40) } });
      return rows;
    };
    const AsyncFunction = (async () => {}).constructor;
    const result = await new AsyncFunction("osm", "log", "show", "input", "chart", m.code)(osm, log, show, input, chart);
    const traffic = planet.builds.names ? await planet.names.traffic().catch(() => null) : null;
    post({ done: { result: asResult(result), shown: shown.has(result), ms: Math.round(performance.now() - t0), traffic } });
  } catch (err) {
    post({ error: { message: err?.message || String(err), stack: err?.stack || "" } });
  }
};
