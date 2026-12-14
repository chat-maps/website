// The goblin test suite: messages sent through the app's own path (js/core/interpret.js,
// then js/core/data.js fetchLayer, plugins and all), answered from a local GOB or a
// goblin sidecar by a stand-in for js/core/gobworker.js. Writes what came back, for
// tools/goblin/score.mjs to compare.
//   node tools/goblin/suite.mjs gob LOCAL.gob OUT.json [filter]
//   node tools/goblin/suite.mjs goblin SIDECAR_DIR OUT.json [filter]
// (SUITE=ontario for ONTARIO's messages, not MESSAGES.)
// Area outlines come from the boundary file (the network), the same for both.

import { open, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { openGob } from "../../js/gob/index.js";
import { openGoblin } from "../../js/goblin/index.js";
import { hintsOf } from "../../js/goblin/themes.js";
import { makeFilter } from "../../js/core/filters.js";
import { keepInArea, clipToArea, insideOnly } from "../../js/core/area.js";
import { prepareCatalog } from "../../js/core/catalog.js";
import { emptySpec } from "../../js/core/spec.js";
import { interpret } from "../../js/core/interpret.js";
import { localPlacesFetch } from "../local-places.mjs";

export const MESSAGES = [
  "parks in kitchener",
  "schools in waterloo, ontario",
  "playgrounds in waterloo, ontario",
  "bus routes in kitchener",
  "grocery stores in cambridge, ontario",
  "cafes in kitchener",
  "restaurants in waterloo, ontario",
  "bike lanes in waterloo, ontario",
  "trails in region of waterloo",
  "rivers in region of waterloo",
  "golf courses in region of waterloo",
  "libraries in region of waterloo",
  "churches in kitchener",
  "malls in kitchener",
  "parking in waterloo, ontario",
  "buildings in waterloo, ontario",
  "wards in kitchener",
];

// SUITE=ontario: messages from across the province, for a sidecar of all of it.
export const ONTARIO = [
  "parks in ottawa",
  "cafes in toronto",
  "bus routes in ottawa",
  "schools in london, ontario",
  "hospitals in hamilton, ontario",
  "libraries in windsor, ontario",
  "golf courses in barrie",
  "grocery stores in greater sudbury",
  "trails in thunder bay",
  "lakes in muskoka",
  "water in wawa, ontario",
  "wetlands in timmins",
  "rivers in greater sudbury",
  "beaches in prince edward county",
  "campgrounds in algoma district",
  "parking in kingston, ontario",
];

const [kind, path, out, filter] = process.argv.slice(2);
let source;
if (kind === "gob") {
  const fh = await open(path);
  source = await openGob({ read: async (o, n) => { const b = Buffer.alloc(n); await fh.read(b, 0, n, o); return new Uint8Array(b.buffer, b.byteOffset, n); } }, { tileCacheSize: 1024 });
} else {
  const files = new Map();
  const fetchLocal = async (u, opts) => {
    const file = path + u.slice("local".length).split("?")[0];
    if (!files.has(file)) files.set(file, await readFile(file));
    const all = files.get(file);
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  source = await openGoblin("local", { fetch: fetchLocal, cacheSize: 4096 });
}
let bytes = 0; // compressed bytes of the tiles each query read

// js/core/gobworker.js, answering from `source`.
globalThis.Worker = class {
  postMessage(m) {
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    (async () => {
      if (m.op === "open") return source.info;
      if (m.op === "tileCount") return source.tilesFor(m.bbox).length;
      if (m.op === "tileBytes") return source.tilesFor(m.bbox).reduce((n, t) => n + t.bytes, 0);
      if (m.op === "query") {
        const { filter, area, ...q } = m.q;
        const fc = keepInArea(await source.query({ ...q, filter: makeFilter(filter), ...hintsOf(filter) }), area);
        bytes += fc.stats?.bytes || 0;
        if (process.env.THEMES) console.error(`  ${(process.env.THEMES === "full" ? JSON.stringify(filter) : JSON.stringify(filter).slice(0, 90))} tiles ${fc.stats.tiles} themes ${(fc.stats.themes >>> 0).toString(2).padStart(7, "0").split("").reverse().join("")}`);
        return fc;
      }
      if (m.op === "cancel") return null;
      throw new Error(`unknown op ${m.op}`);
    })().then((result) => reply({ result }), (err) => reply({ error: { name: err.name, message: err.message } }));
  }
};
const { fetchLayer, fetchOutline } = await import("../../js/core/data.js");

const root = new URL("../../", import.meta.url);
const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("data/catalog.json", root), "utf8")));
const fetchFile = localPlacesFetch();
const NEAR = [-80.49, 43.45];

// What a feature is, as the map draws and measures it.
const R = 6371008.8, rad = Math.PI / 180;
const km = (a, b) => Math.hypot((b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad), (b[1] - a[1]) * rad) * R / 1000;
const lineKm = (l) => l.reduce((s, p, i) => (i ? s + km(l[i - 1], p) : 0), 0);
const ringKm2 = (r) => { let s = 0; const k = Math.cos(r[0][1] * rad) * rad * R / 1000, j = rad * R / 1000; for (let i = 1; i < r.length; i++) s += (r[i - 1][0] * k) * (r[i][1] * j) - (r[i][0] * k) * (r[i - 1][1] * j); return Math.abs(s) / 2; };
function measure(g) {
  if (!g) return { type: null };
  switch (g.type) {
    case "Point": return { type: "Point" };
    case "LineString": return { type: "Line", km: lineKm(g.coordinates) };
    case "MultiLineString": return { type: "Line", km: g.coordinates.reduce((s, l) => s + lineKm(l), 0) };
    case "Polygon": return { type: "Area", km2: ringKm2(g.coordinates[0]) - g.coordinates.slice(1).reduce((s, r) => s + ringKm2(r), 0) };
    case "MultiPolygon": return { type: "Area", km2: g.coordinates.reduce((s, p) => s + ringKm2(p[0]) - p.slice(1).reduce((t, r) => t + ringKm2(r), 0), 0) };
    case "GeometryCollection": return { type: "Collection" };
    default: return { type: g.type };
  }
}

const results = [];
for (const text of (process.env.SUITE === "ontario" ? ONTARIO : MESSAGES).filter((m) => !filter || m.includes(filter))) {
  const spec = emptySpec();
  const t0 = Date.now();
  let res;
  try { res = await interpret({ catalog, spec, text, near: NEAR, fetch: fetchFile }); } catch (err) { results.push({ text, error: `interpret: ${err.message}` }); continue; }
  const places = spec.places.filter((p) => typeof p !== "string");
  const area = [];
  for (const p of places) area.push((await fetchOutline(p).catch(() => null)) || null);
  const bbox = places.length ? [Math.min(...places.map((p) => p.bbox[0])), Math.min(...places.map((p) => p.bbox[1])), Math.max(...places.map((p) => p.bbox[2])), Math.max(...places.map((p) => p.bbox[3]))] : null;
  const layers = [];
  for (const layer of spec.layers) {
    bytes = 0;
    const t1 = Date.now();
    try {
      const a = area.length && area.every(Boolean) ? area : null;
      const { geojson: all, fields } = await fetchLayer(layer, bbox, { area: a });
      // As js/main.js keeps it: clipped to the area, the parts outside left out.
      const geojson = insideOnly(a ? clipToArea(all, a) : all);
      const features = {};
      for (const f of geojson.features) {
        const p = f.properties;
        const tags = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("@") && !k.startsWith("_")));
        const facts = fields ? Object.fromEntries(Object.keys(fields).map((k) => [k, p[k] ?? p[`_${k}`]]).filter(([, v]) => v !== undefined)) : {};
        features[`${p["@type"]}/${p["@id"]}`] = { tags, ...measure(f.geometry), tile: !!p["@tile"] && !p._ov, ov: !!p._ov, facts };
      }
      layers.push({ label: layer.label, tags: layer.tags, n: geojson.features.length, bytes, ms: Date.now() - t1, fields: fields ? Object.keys(fields) : [], features });
    } catch (err) {
      layers.push({ label: layer.label, error: err.message });
    }
  }
  results.push({ text, reply: res.by === "parser" ? res.reply : null, places: places.map((p) => p.name), ms: Date.now() - t0, layers });
  console.error(`${text}: ${layers.map((l) => `${l.label} ${l.n ?? l.error}`).join(", ")}`);
}
await writeFile(out, JSON.stringify({ kind, path, results }));
