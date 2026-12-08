import { loadCatalog, resolveFeature } from "./catalog.js";
import { fetchLayer, fetchOutline, describeQuery, findNamed } from "./data.js";
import { searchPlaces, findPlaces, describePlace } from "./places.js";
import { interpret } from "./interpret.js";
import { isUndo } from "./parse.js";
import { boxPolygon, unionBox, clipToArea, outsideArea, insideOnly, featureInArea } from "./area.js";
import { labelGeoJSON, labelColor } from "./labels.js";
import { sideBySide } from "./bundle.js";
import { emptySpec, describeArea, describeLayer, setConcept, featureToLayer, syncCounter, isUnsure, alternativesFor, applyAlternative } from "./spec.js";
import { formatTags } from "./catalog.js";
import { MODELS, DEFAULT_MODEL, webgpuStatus, loadModel, isLoaded, loadedModel, cachedModels, largestModel, onModelReply, requestActions } from "./llm.js";
import { logEvent, setContext, captureErrors, formatLog, snapshotLog, restoreLog, clearLog } from "./sessionlog.js";
import { loadSession, clearSession, createSaver } from "./persist.js";
import { buildSVG } from "./svg.js";
import { createProgress } from "./progress.js";

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid);
  return e;
};

const state = {
  catalog: null,
  spec: emptySpec(),
  data: new Map(), // layerId -> GeoJSON FeatureCollection
  status: new Map(), // layerId -> string
  outlines: new Map(), // place osm id -> its boundary geometry, or null if it has none
  busy: false,
  chat: [], // {who, text}: chat messages kept across reloads
  history: [], // {spec, text}: the map before each chat change, for undo (not kept across reloads)
};

// Work in progress survives reloads (see js/persist.js).
const saver = createSaver(() => ({
  spec: state.spec,
  chat: state.chat,
  view: currentView(),
  log: snapshotLog(),
}));

function currentView() {
  try {
    return { center: map.getCenter().toArray(), zoom: map.getZoom() };
  } catch {
    return undefined; // map not created yet
  }
}

// ---------- map ----------
// Basemap: OpenFreeMap's Positron, a pale vector style made to sit under
// thematic layers (free, no key). If it can't be loaded, fall back to a
// plain background so the app still works.
const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const PLAIN_STYLE = {
  version: 8,
  sources: {},
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  layers: [{ id: "background", type: "background", paint: { "background-color": "#f7f5f0" } }],
};

let basemapError = null;
async function loadBasemapStyle() {
  try {
    const res = await fetch(BASEMAP_STYLE_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn("Basemap unavailable, using a plain background:", err);
    basemapError = err.message;
    return PLAIN_STYLE;
  }
}

const baseStyle = await loadBasemapStyle();
// Basemap layers other than the background can be toggled off; their
// original visibility is restored when toggled back on.
const basemapLayers = baseStyle.layers
  .filter((l) => l.type !== "background")
  .map((l) => ({ id: l.id, visibility: l.layout?.visibility || "visible" }));
// Our layers go under the basemap's labels so names stay readable; our own
// labels go on top, so they win where labels collide.
const labelsBefore = baseStyle.layers.find((l) => l.type === "symbol")?.id;
const LABEL_FONT = ["Noto Sans Regular"];

const map = new maplibregl.Map({
  container: "map",
  center: [-80.49, 43.45],
  zoom: 11,
  attributionControl: { compact: true },
  style: baseStyle,
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
map.addControl(new maplibregl.ScaleControl(), "bottom-left");

function setBasemapVisible(on) {
  for (const l of basemapLayers) map.setLayoutProperty(l.id, "visibility", on ? l.visibility : "none");
}
let mapLoaded = false;
const mapReady = new Promise((r) => map.on("load", () => r((mapLoaded = true))));

let highlighted = null; // the hovered line, see highlight()
function renderMap() {
  highlighted = null; // the layers are made afresh, unhighlighted
  const style = map.getStyle();
  for (const l of style.layers) if (l.id.startsWith("u:")) map.removeLayer(l.id);
  for (const id of Object.keys(style.sources)) {
    if (id.startsWith("u:") && !state.spec.layers.some((l) => id === "u:" + l.id || id === `u:${l.id}:labels`)) map.removeSource(id);
  }
  for (const l of state.spec.layers) {
    const src = "u:" + l.id;
    const raw = state.data.get(l.id) || { type: "FeatureCollection", features: [] };
    // Routes in their own colours share streets side by side (js/bundle.js).
    const bundled = l.style.routeColors && l.tags.type === "route";
    const data = bundled ? bundledSource(raw) : raw;
    if (map.getSource(src)) map.getSource(src).setData(data);
    else map.addSource(src, { type: "geojson", data });
    const { color, width, dash, fill, visible, routeColors } = l.style;
    // Each route in its own OSM colour, where it has a valid one.
    const lineColor = routeColors ? ["to-color", ["get", "colour"], color] : color;
    const offset = bundled ? { "line-offset": ["*", ["coalesce", ["get", "_slot"], 0], width + 1] } : {};
    const vis = visible ? "visible" : "none";
    // Parts of lines outside the area (js/area.js) are drawn thin and grey, as context.
    const inside = ["!=", ["get", "_outside"], true];
    const isPoly = ["all", inside, ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false]];
    map.addLayer({
      id: `u:${l.id}:outside`, type: "line", source: src, filter: ["==", ["get", "_outside"], true],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": OUTSIDE_COLOR, "line-width": Math.max(1, width * 0.6) },
    }, labelsBefore);
    map.addLayer({
      id: `u:${l.id}:fill`, type: "fill", source: src, filter: isPoly,
      layout: { visibility: fill ? vis : "none" },
      paint: { "fill-color": color, "fill-opacity": 0.18 },
    }, labelsBefore);
    map.addLayer({
      id: `u:${l.id}:line`, type: "line", source: src,
      filter: ["all", inside, ["match", ["geometry-type"], ["LineString", "MultiLineString", "Polygon", "MultiPolygon"], true, false]],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": lineColor, "line-width": width, ...offset, ...(dash ? { "line-dasharray": [3, 2] } : {}) },
    }, labelsBefore);
    // The line under the mouse, drawn over the others (see highlight()).
    map.addLayer({
      id: `u:${l.id}:hl`, type: "line", source: src, filter: ["==", ["get", "@id"], -1],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": lineColor, "line-width": width + 2.5, ...offset },
    });
    map.addLayer({
      id: `u:${l.id}:pt`, type: "circle", source: src,
      filter: ["all", inside, ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false]],
      layout: { visibility: vis },
      paint: { "circle-color": color, "circle-radius": width + 1.5, "circle-stroke-color": "#fff", "circle-stroke-width": 1 },
    }, labelsBefore);
  }
  // The scrim and the area's outline go over the layers just drawn.
  for (const id of ["scrim", "area"]) if (map.getLayer(id)) map.moveLayer(id, labelsBefore);
  // Labels, above everything. Where labels collide, the layer with fewer of
  // them wins (a few riding names over hundreds of parks): MapLibre places
  // the topmost symbol layer first, so add those last.
  const labelled = state.spec.layers
    .filter((l) => l.style.labels)
    .map((l) => ({ l, data: labelSource(state.data.get(l.id)) }))
    .sort((a, b) => b.data.features.length - a.data.features.length);
  for (const { l, data } of labelled) {
    const src = `u:${l.id}:labels`;
    if (map.getSource(src)) map.getSource(src).setData(data);
    else map.addSource(src, { type: "geojson", data });
    const vis = l.style.visible ? "visible" : "none";
    const text = { "text-field": ["get", "name"], "text-font": LABEL_FONT, "text-size": 13, "text-max-width": 8 };
    const textColor = l.style.routeColors ? ["coalesce", ["get", "color"], labelColor(l.style.color)] : labelColor(l.style.color);
    const paint = { "text-color": textColor, "text-halo-color": "#fff", "text-halo-width": 1.5 };
    map.addLayer({
      id: `u:${l.id}:label`, type: "symbol", source: src, filter: ["!=", ["get", "kind"], "line"],
      layout: { ...text, visibility: vis, "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 0.6 },
      paint,
    });
    map.addLayer({
      id: `u:${l.id}:linelabel`, type: "symbol", source: src, filter: ["==", ["get", "kind"], "line"],
      layout: { ...text, visibility: vis, "symbol-placement": "line", "symbol-spacing": 400 },
      paint,
    });
  }
}

// ---------- feature tags on hover ----------
// Hover a feature to see its OSM tags; click to pin the popup (to copy tags
// or follow the link), click elsewhere or press Esc to close it.
const tagPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: "340px", className: "tagpop" });
let tagPinned = false;
const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function featureAt(point) {
  if (!map.isStyleLoaded()) return null;
  const layers = map.getStyle().layers.filter((l) => /^u:L\d+:(fill|line|pt)$/.test(l.id)).map((l) => l.id);
  if (!layers.length) return null;
  const box = [[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]];
  return map.queryRenderedFeatures(box, { layers })[0] || null;
}

function tagsHTML(f) {
  const layer = state.spec.layers.find((l) => f.layer.id.startsWith(`u:${l.id}:`));
  const { "@type": type, "@id": id, ...tags } = f.properties;
  const rows = Object.entries(tags).sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `<tr><th>${escapeHTML(k)}</th><td>${escapeHTML(v)}</td></tr>`).join("");
  const osm = type && id ? `<a href="https://www.openstreetmap.org/${type}/${id}" target="_blank" rel="noopener">${type} ${id}</a>` : "";
  return `<div class="tagpop-head">${escapeHTML(layer ? `${layer.id} ${layer.label}` : "")} ${osm}</div><table>${rows}</table>`;
}

// Hovering a line (a bus route, a trail) draws it on top, thicker, and fades
// the other lines, to follow it through the network.
function highlight(f) {
  const target = f && f.layer.id.endsWith(":line") && f.properties["@id"] !== undefined ? f : null;
  const key = target ? `${target.layer.id} ${target.properties["@type"]} ${target.properties["@id"]}` : null;
  if (key === highlighted) return;
  highlighted = key;
  const layers = map.getStyle().layers.map((l) => l.id);
  for (const id of layers) {
    if (/^u:L\d+:line$/.test(id)) map.setPaintProperty(id, "line-opacity", target ? 0.25 : 1);
    if (/^u:L\d+:hl$/.test(id)) {
      const mine = target && target.layer.id === id.replace(/:hl$/, ":line");
      map.setFilter(id, mine
        ? ["all", ["==", ["get", "@id"], target.properties["@id"]], ["==", ["get", "@type"], target.properties["@type"]], ["!=", ["get", "_outside"], true]]
        : ["==", ["get", "@id"], -1]);
    }
  }
}

function showTags(e, pin) {
  const f = featureAt(e.point);
  if (!tagPinned || pin) highlight(f);
  map.getCanvas().style.cursor = f ? "pointer" : "";
  if (!f) {
    if (pin || !tagPinned) {
      tagPopup.remove();
      tagPinned = false;
    }
    return;
  }
  if (tagPinned && !pin) return;
  tagPinned = pin;
  tagPopup.setLngLat(e.lngLat).setHTML(tagsHTML(f)).addTo(map);
}
map.on("mousemove", (e) => showTags(e, false));
map.on("click", (e) => showTags(e, true));
map.on("mouseout", () => tagPinned || (tagPopup.remove(), highlight(null)));
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && tagPopup.isOpen()) {
    tagPopup.remove();
    tagPinned = false;
    highlight(null);
  }
});

// Side-by-side pieces, worked out once per loaded layer.
const bundleCache = new WeakMap();
function bundledSource(fc) {
  if (!bundleCache.has(fc)) bundleCache.set(fc, sideBySide(fc));
  return bundleCache.get(fc);
}

// Label features are worked out once per loaded layer.
const labelCache = new WeakMap();
function labelSource(fc) {
  if (!fc) return { type: "FeatureCollection", features: [] };
  if (!labelCache.has(fc)) labelCache.set(fc, labelGeoJSON(insideOnly(fc)));
  return labelCache.get(fc);
}

// ---------- chat log ----------
// keep: false for transient messages (welcome, progress) that shouldn't be
// restored after a reload.
function say(who, text, { keep = true } = {}) {
  logEvent(who === "user" ? "user" : "app", text);
  if (keep) {
    state.chat.push({ who, text });
    saver.schedule();
  }
  return showMessage(who, text);
}

function showMessage(who, text) {
  const log = $("#log");
  const m = el("div", { class: `msg ${who}` }, text);
  log.append(m);
  log.scrollTop = log.scrollHeight;
  return m;
}

const progress = createProgress($("#progress"));

// While busy, `label` is what's happening (shown in the progress card over
// the map), with optional `fraction` (0..1, null if unknown) and `detail`.
// When not busy, `label` is a short note under the composer.
function setBusy(b, label = "", { fraction = null, detail = "" } = {}) {
  state.busy = b;
  $("#send").disabled = b;
  $("#undo").disabled = b || !state.history.length;
  $("#status").textContent = b ? "" : label;
  if (b) progress.show({ label, detail, fraction });
  else progress.hide();
}

// ---------- area ----------
// The area is the map view, unless places are named: then it is their
// outlines (from the place index and the OSM boundary relations).
const viewBbox = () => {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
};

// Look up places the model named, load their outlines, and set spec.bbox.
async function resolveArea() {
  const spec = state.spec;
  if (!spec.places.length) {
    spec.bbox ||= viewBbox();
    renderArea();
    return true;
  }
  const names = spec.places.filter((p) => typeof p === "string");
  if (names.length) {
    setBusy(true, "Looking up places", { detail: names.join("; ") });
    const near = map.getCenter().toArray();
    const { found, missing } = await findPlaces(spec.places, { near });
    spec.places = found;
    spec.bbox = null;
    if (missing.length) {
      say("sys", `Couldn't find ${missing.map((m) => `"${m}"`).join(" or ")}${found.length ? "" : ", so the area is the map view. Search for a place in the Area box to change it"}.`);
    }
    if (!found.length) return resolveArea();
  }
  if (!spec.bbox) {
    spec.bbox = unionBox(spec.places.map((p) => p.bbox));
    map.fitBounds([[spec.bbox[0], spec.bbox[1]], [spec.bbox[2], spec.bbox[3]]], { padding: 20, duration: 600 });
  }
  for (const p of spec.places) {
    if (state.outlines.has(p.osm)) continue;
    setBusy(true, `Loading the outline of ${p.name}`, { detail: "reading its boundary from OpenStreetMap…" });
    try {
      const onProgress = (x) => setBusy(true, `Loading the outline of ${p.name}`, { fraction: x.total ? x.done / x.total : null, detail: `${x.phase === "tiles" ? "tile" : "shape"} ${x.done} of ${x.total}` });
      state.outlines.set(p.osm, await fetchOutline(p, { onProgress }));
    } catch (err) {
      logEvent("error", `outline of ${p.osm}: ${err.stack || err.message}`);
      state.outlines.set(p.osm, null); // fall back to its box
    }
  }
  renderArea();
  return true;
}

// The area as (Multi)Polygons, or null for the map view (no clipping: the
// data was read for the view's box).
function areaGeometry() {
  const places = state.spec.places.filter((p) => typeof p !== "string");
  return places.length ? places.map((p) => state.outlines.get(p.osm) || boxPolygon(p.bbox)) : null;
}

const SCRIM_OPACITY = 0.6;
const OUTSIDE_COLOR = "#6b7280"; // Tailwind gray-500; lighter under the scrim

function renderArea() {
  const spec = state.spec;
  const area = areaGeometry();
  const data = { type: "FeatureCollection", features: (area || []).map((geometry) => ({ type: "Feature", properties: {}, geometry })) };
  // A scrim over everything outside the area: what's there (the rest of a
  // route, the next town) stays visible but recedes.
  const outside = { type: "FeatureCollection", features: area ? [{ type: "Feature", properties: {}, geometry: outsideArea(area) }] : [] };
  if (map.getSource("area")) {
    map.getSource("area").setData(data);
    map.getSource("outside").setData(outside);
  } else if (mapLoaded) {
    map.addSource("area", { type: "geojson", data });
    map.addSource("outside", { type: "geojson", data: outside });
    map.addLayer({ id: "scrim", type: "fill", source: "outside", paint: { "fill-color": "#fff", "fill-opacity": SCRIM_OPACITY } }, labelsBefore);
    map.addLayer({ id: "area", type: "line", source: "area", paint: { "line-color": "#333", "line-width": 1.5, "line-opacity": 0.6, "line-dasharray": [4, 2] } }, labelsBefore);
  }
  const chips = $("#areachips");
  chips.replaceChildren(
    ...(spec.places.length
      ? spec.places.map((p, i) => el("span", { class: "chip", title: typeof p === "string" ? "not looked up yet" : describePlace(p) },
          typeof p === "string" ? p : p.name,
          el("button", { class: "small", title: "remove", onclick: () => setPlaces(spec.places.filter((_, j) => j !== i)) }, "✕")))
      : [el("span", { class: "chip view" }, "Map view")]),
  );
  updateReloadButton();
}

// In map-view mode, offer to re-read the layers once the view has moved.
function updateReloadButton() {
  const s = state.spec;
  const moved = s.bbox && viewBbox().some((v, i) => Math.abs(v - s.bbox[i]) > 1e-6);
  $("#reloadview").hidden = !(moved && !s.places.length && s.layers.length);
}

async function setPlaces(places) {
  if (state.busy) return;
  state.spec.places = places;
  state.spec.bbox = null;
  logEvent("app", `area → ${describeArea(state.spec)}`);
  await refetchAll();
  setBusy(false);
}

async function reloadForView() {
  if (state.busy) return;
  state.spec.bbox = viewBbox();
  await refetchAll();
  setBusy(false);
}

// Place search box with suggestions as you type.
function setupAreaSearch() {
  const input = $("#areainput");
  const list = $("#areasugg");
  let results = [];
  let timer;
  const hide = () => { list.hidden = true; };
  const pick = (p) => {
    input.value = "";
    hide();
    if (!state.spec.places.some((x) => x.osm === p.osm)) setPlaces([...state.spec.places, p]);
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value;
      const r = await searchPlaces(q, { near: map.getCenter().toArray() }).catch(() => []);
      if (q !== input.value) return; // typed on meanwhile
      results = r;
      list.replaceChildren(...r.map((p) => el("li", { onmousedown: (e) => { e.preventDefault(); pick(p); } }, describePlace(p))));
      list.hidden = !r.length;
    }, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && results.length && !list.hidden) pick(results[0]);
    if (e.key === "Escape") hide();
  });
  input.addEventListener("blur", hide);
}

// ---------- data ----------
async function fetchLayers(ids) {
  const spec = state.spec;
  const area = areaGeometry();
  const n = ids.length;
  for (const [i, id] of ids.entries()) {
    const l = spec.layers.find((x) => x.id === id);
    if (!l) continue;
    state.status.set(id, "loading…");
    renderPanel();
    const name = l.label || l.conceptName;
    const label = n > 1 ? `Layer ${i + 1} of ${n}: reading ${name}` : `Reading ${name}`;
    setBusy(true, label, { fraction: i / n, detail: "opening the OpenStreetMap data…" });
    try {
      const mb = (b) => (b / 1e6).toFixed(1);
      // Rough split of a layer's time: 70% reading its tiles, 30% assembling
      // relations (boundaries, routes), which may download more tiles.
      const onProgress = (p) => {
        const f = p.total ? p.done / p.total : 0;
        const tiles = p.phase === "tiles";
        setBusy(true, label, {
          fraction: (i + (tiles ? 0.7 * f : 0.7 + 0.3 * f)) / n,
          detail: `${tiles ? `tile ${p.done} of ${p.total}` : `assembling shape ${p.done} of ${p.total}`} · ${mb(p.downloaded)} MB downloaded`,
        });
      };
      const t0 = performance.now();
      const { geojson: all, stats } = await fetchLayer(l, spec.bbox, { onProgress });
      const geojson = area ? clipToArea(all, area) : all;
      state.data.set(id, geojson);
      const count = insideOnly(geojson).features.length;
      state.status.set(id, `${count} features`);
      logEvent("data", `${l.id} ${JSON.stringify(l.tags)}: ${count} features (${all.features.length} before keeping the area) in ${((performance.now() - t0) / 1000).toFixed(1)}s ${JSON.stringify(stats)}`);
    } catch (err) {
      state.status.set(id, "error");
      logEvent("error", err.stack || err.message);
      say("sys", `${l.id} (${l.conceptName}): ${err.message}`);
    }
    renderMap();
    renderPanel();
  }
}

async function refetchAll() {
  state.data.clear();
  if (!(await resolveArea())) return;
  await fetchLayers(state.spec.layers.map((l) => l.id));
}

// ---------- chat ----------
async function ensureModel() {
  if (isLoaded()) return true;
  const gpu = await webgpuStatus();
  if (!gpu.ok) {
    say("sys", `${gpu.reason} You can still build maps with the manual controls below.`);
    return false;
  }
  const m = say("sys", "Loading model (first time downloads it; later loads come from cache)…", { keep: false });
  setBusy(true, "Loading the language model", { fraction: 0 });
  await loadModel($("#model").value, (text, p) => {
    // WebLLM's text ends with a long "It can take a while…" note; keep the facts.
    setBusy(true, "Loading the language model", { fraction: p || 0, detail: text.split(/\. It can take/)[0] });
  });
  m.textContent = "Model loaded.";
  setContext("model", loadedModel());
  logEvent("app", `Model loaded: ${loadedModel()}`);
  return true;
}

// Put the map back as it was before the last chat change.
async function undo() {
  const last = state.history.pop();
  if (!last) {
    say("sys", "Nothing to undo.");
    return;
  }
  const now = state.spec;
  const tags = (spec, id) => JSON.stringify(spec.layers.find((l) => l.id === id)?.tags);
  const placesChanged = JSON.stringify(now.places) !== JSON.stringify(last.spec.places);
  state.spec = last.spec;
  syncCounter(state.spec);
  // Data stays for layers that show the same thing as before.
  for (const id of [...state.data.keys()]) if (tags(now, id) !== tags(state.spec, id)) state.data.delete(id);
  logEvent("app", `undo: "${last.text}"`);
  say("sys", `Undid “${last.text}”.`);
  renderPanel();
  renderMap();
  saver.schedule();
  if (placesChanged) await refetchAll();
  else {
    const missing = state.spec.layers.filter((l) => !state.data.has(l.id)).map((l) => l.id);
    if (missing.length && (await resolveArea())) await fetchLayers(missing);
  }
}

async function onSend() {
  const text = $("#input").value.trim();
  if (!text || state.busy) return;
  $("#input").value = "";
  say("user", text);
  try {
    // The rule-based parser (js/parse.js) reads what it can; the model, loaded
    // only when needed, the rest. Either only proposes actions; applyActions
    // carries them out.
    const noModel = new Error("no model");
    const ask = async (...args) => {
      if (!(await ensureModel())) throw noModel;
      setBusy(true, "Working out what to do", { detail: `${loadedModel()?.replace(/-q4f.*$/, "")} usually takes 5–30 s` });
      return requestActions(...args);
    };
    if (isUndo(text)) return await undo();
    // Features by name, in the current area ("show the ixpress").
    const lookup = async (name, spec) => {
      if (!spec || !(await resolveArea())) return null;
      setBusy(true, `Looking for “${name}” in the area`);
      const area = areaGeometry();
      return findNamed(name, state.spec.bbox, { keep: (f) => !area || featureInArea(f, area) });
    };
    setBusy(true, "Working out what to do");
    const before = structuredClone(state.spec);
    const t0 = performance.now();
    let res;
    try {
      res = await interpret({ catalog: state.catalog, spec: state.spec, text, ask, lookup, near: map.getCenter().toArray(), parser: "first" });
    } catch (err) {
      if (err === noModel) return;
      throw err;
    }
    const { changes: ch, by, reply } = res;
    if (JSON.stringify(before) !== JSON.stringify(state.spec)) state.history = [...state.history.slice(-29), { spec: before, text }];
    if (by === "parser") logEvent("parser", JSON.stringify(reply));
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    if (ch.missingPlaces.length) {
      ch.notes.push(`couldn't find ${ch.missingPlaces.map((m) => `"${m}"`).join(" or ")}${state.spec.places.length ? "" : ", so the area is the map view; search for a place in the Area box to change it"}`);
    }
    say("sys", ch.notes.length
      ? `Done in ${secs}s${by === "parser" ? " (without the model)" : ""}:\n${ch.notes.map((n) => `• ${n}`).join("\n")}`
      : "No changes understood. Try being more specific, or edit layers directly.");
    offerChoices(state.spec.layers.filter((l) => ch.refetch.has(l.id)));
    for (const id of [...state.data.keys()]) if (!state.spec.layers.some((l) => l.id === id)) state.data.delete(id);
    renderPanel();
    renderMap();
    if (ch.placesChanged) await refetchAll();
    else if (ch.refetch.size && (await resolveArea())) await fetchLayers([...ch.refetch]);
  } catch (err) {
    console.error(err);
    logEvent("error", err.stack || err.message);
    say("sys", `Error: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// ---------- unsure matches ----------
// Buttons to swap an unsure layer for one of its alternatives, or keep it.
function choicesFor(l) {
  const pick = async (alt) => {
    // Clicked while something else runs (e.g. the first fetch): queue it.
    while (state.busy) await new Promise((r) => setTimeout(r, 200));
    if (!state.spec.layers.includes(l)) return; // deleted meanwhile
    const before = l.conceptName;
    if (alt) applyAlternative(state.catalog, l, alt);
    else delete l.match;
    logEvent("app", alt ? `${l.id}: switched from ${before} to ${alt.name} (${formatTags(alt.tags)})` : `${l.id}: kept ${before}`);
    renderPanel();
    if (alt) {
      if (await resolveArea()) await fetchLayers([l.id]);
      setBusy(false);
    }
  };
  return el("div", { class: "choices" },
    alternativesFor(state.catalog, l).map((alt) =>
      el("button", { title: formatTags(alt.tags, 6), onclick: () => pick(alt) }, alt.conceptId ? alt.name : `${alt.name}: ${formatTags(alt.tags)}`)),
    el("button", { class: "keep", onclick: () => pick(null) }, `Keep ${l.conceptName}`),
  );
}

// After a chat message: the choices for each layer that is still unsure.
// Not saved with the chat; the layer panel keeps them after a reload.
function offerChoices(layers) {
  for (const l of layers.filter(isUnsure)) {
    const box = el("div", { class: "msg sys choicebox" }, `${l.id} "${l.label}": use instead?`, choicesFor(l));
    box.addEventListener("click", (e) => {
      if (e.target.tagName === "BUTTON") box.querySelectorAll("button").forEach((b) => (b.disabled = true));
    });
    $("#log").append(box);
  }
  $("#log").scrollTop = $("#log").scrollHeight;
}

// ---------- layer panel ----------
function renderPanel() {
  saver.schedule();
  const spec = state.spec;
  $("#title").value = spec.title;
  renderArea();
  const list = $("#layers");
  list.replaceChildren();
  spec.layers.forEach((l, i) => {
    const conceptSel = el(
      "select",
      {
        title: "OSM concept this layer queries",
        onchange: async (e) => {
          setConcept(state.catalog, l, e.target.value);
          renderPanel();
          await fetchLayers([l.id]);
          setBusy(false);
        },
      },
      [...new Set([l.conceptId, ...(l.candidates || [])])]
        .filter(Boolean)
        .map((id) => el("option", { value: id, selected: id === l.conceptId }, state.catalog.byId.get(id)?.name || id))
    );
    if (!l.conceptId) conceptSel.prepend(el("option", { selected: true, value: "" }, "Custom tags"));
    const upd = (fn) => (e) => { fn(e); renderMap(); };
    list.append(
      el("div", { class: "layer" },
        el("div", { class: "row" },
          el("input", { type: "checkbox", checked: l.style.visible, title: "visible", onchange: upd((e) => (l.style.visible = e.target.checked)) }),
          el("strong", {}, `${l.id} `),
          el("input", { class: "lbl", value: l.label, onchange: (e) => (l.label = e.target.value) }),
          el("button", { class: "small", title: "move up", disabled: i === 0, onclick: () => { spec.layers.splice(i - 1, 0, spec.layers.splice(i, 1)[0]); renderPanel(); renderMap(); } }, "↑"),
          el("button", { class: "small", title: "delete", onclick: () => { spec.layers.splice(i, 1); state.data.delete(l.id); renderPanel(); renderMap(); } }, "✕"),
        ),
        el("div", { class: "row" }, conceptSel, el("span", { class: "muted" }, state.status.get(l.id) || "")),
        isUnsure(l)
          ? el("div", { class: "unsure" },
              el("strong", {}, "⚠ Not sure this is what you meant"),
              el("ul", {}, l.match.reasons.map((r) => el("li", {}, r))),
              choicesFor(l))
          : null,
        el("div", { class: "row" },
          el("input", { type: "color", value: l.style.color, onchange: upd((e) => (l.style.color = e.target.value)) }),
          el("label", {}, "width ", el("input", { type: "number", min: 0.5, max: 12, step: 0.5, value: l.style.width, onchange: upd((e) => (l.style.width = +e.target.value || 1)) })),
          el("label", {}, el("input", { type: "checkbox", checked: l.style.dash, onchange: upd((e) => (l.style.dash = e.target.checked)) }), " dashed"),
          el("label", {}, el("input", { type: "checkbox", checked: l.style.fill, onchange: upd((e) => (l.style.fill = e.target.checked)) }), " fill"),
          el("label", { title: "show each feature's name" }, el("input", { type: "checkbox", checked: !!l.style.labels, onchange: upd((e) => (l.style.labels = e.target.checked)) }), " labels"),
          l.tags.type === "route" ? el("label", { title: "draw each route in its own colour, from OpenStreetMap" }, el("input", { type: "checkbox", checked: !!l.style.routeColors, onchange: upd((e) => (l.style.routeColors = e.target.checked)) }), " route colours") : null,
        ),
        el("details", {}, el("summary", {}, "query"), el("pre", {}, describeQuery(l, spec.bbox))),
      )
    );
  });
  $("#specjson").value = JSON.stringify(spec, null, 1);
}

// ---------- exports ----------
function download(name, text, type) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = () => state.spec.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "map";

function exportSVG() {
  const b = map.getBounds();
  const c = map.getContainer();
  const svg = buildSVG({
    title: state.spec.title,
    bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
    width: c.clientWidth,
    height: c.clientHeight,
    layers: state.spec.layers.map((l) => ({ ...l, geojson: state.data.get(l.id) })),
    area: areaGeometry(),
    scrimOpacity: SCRIM_OPACITY,
    outsideColor: OUTSIDE_COLOR,
  });
  download(`${slug()}.svg`, svg, "image/svg+xml");
}

function exportGeoJSON() {
  const features = [];
  for (const l of state.spec.layers) {
    for (const f of insideOnly(state.data.get(l.id) || { features: [] }).features) features.push({ ...f, properties: { ...f.properties, _layer: l.id, _label: l.label } });
  }
  download(`${slug()}.geojson`, JSON.stringify({ type: "FeatureCollection", features }), "application/geo+json");
}

// ---------- manual controls ----------
async function manualAdd() {
  const phrase = $("#addphrase").value.trim();
  if (!phrase) return;
  const tagGuess = phrase.includes("=") ? phrase : "";
  const l = featureToLayer(state.catalog, { phrase, osm: tagGuess }, state.spec.layers.length);
  if (!l) return say("sys", `No OSM concept matched "${phrase}". Try different words or key=value tags.`);
  $("#addphrase").value = "";
  say("sys", `Added ${describeLayer(l)}`);
  offerChoices([l]);
  state.spec.layers.push(l);
  renderPanel();
  if (await resolveArea()) await fetchLayers([l.id]);
  setBusy(false);
}

async function applySpecJSON() {
  try {
    const spec = JSON.parse($("#specjson").value);
    if (!Array.isArray(spec.layers)) throw new Error("spec.layers must be an array");
    state.spec = spec;
    syncCounter(spec);
    renderPanel();
    renderMap();
    await refetchAll();
  } catch (err) {
    say("sys", `Spec error: ${err.message}`);
  } finally {
    setBusy(false);
  }
}

// Clears the layers and the chat; keeps the area.
function newMap() {
  const { places, bbox } = state.spec;
  state.spec = { ...emptySpec(), places, bbox };
  state.data.clear();
  state.status.clear();
  state.chat = [];
  $("#log").replaceChildren();
  clearSession();
  clearLog({ context: false }); // a new map starts a new session log; reloads keep it
  renderPanel();
  renderMap();
  say("sys", `Started a new map of ${describeArea(state.spec)}. Describe what you want.`);
}

// Bring back the work from before a reload. Returns true if there was any.
function restoreSession() {
  const saved = loadSession();
  if (!saved) return false;
  restoreLog(saved.log);
  state.spec = { ...emptySpec(), ...saved.spec };
  syncCounter(state.spec);
  state.chat = saved.chat;
  for (const m of saved.chat) showMessage(m.who, m.text);
  if (saved.view?.center && Number.isFinite(saved.view.zoom)) map.jumpTo(saved.view);
  return true;
}

// ---------- boot ----------
// ---------- model choice ----------
// Mark downloaded models in the picker and select the largest of them, so a
// reload doesn't default to a model that would need downloading.
async function preferCachedModel(f16) {
  const cached = await cachedModels(f16);
  for (const opt of $("#model").options) {
    const m = MODELS.find((x) => x.id === opt.value);
    opt.textContent = cached.has(opt.value) ? `${m.label} ✓ downloaded` : m.label;
  }
  $("#model").value = largestModel(cached) ?? DEFAULT_MODEL;
  setContext("cached models", [...cached].join(", ") || "none");
}

// ---------- session log ----------
async function copySessionLog() {
  const text = formatLog({ spec: state.spec });
  try {
    await navigator.clipboard.writeText(text);
    setBusy(false, "Session log copied to the clipboard.");
  } catch {
    download(`chat-map-log-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`, text, "text/plain");
    setBusy(false, "Couldn't use the clipboard, so the session log was downloaded instead.");
  }
}

async function boot() {
  for (const m of MODELS) $("#model").append(el("option", { value: m.id }, m.label));
  $("#model").value = DEFAULT_MODEL;
  $("#send").onclick = onSend;
  $("#undo").onclick = async () => {
    if (state.busy) return;
    try {
      await undo();
    } finally {
      setBusy(false);
    }
  };
  $("#input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(); } });
  $("#new").onclick = newMap;
  $("#svg").onclick = exportSVG;
  $("#geojson").onclick = exportGeoJSON;
  $("#specdl").onclick = () => download(`${slug()}.mapspec.json`, JSON.stringify(state.spec, null, 2), "application/json");
  $("#addbtn").onclick = manualAdd;
  $("#addphrase").addEventListener("keydown", (e) => e.key === "Enter" && manualAdd());
  $("#reloadview").onclick = reloadForView;
  setupAreaSearch();
  $("#applyspec").onclick = applySpecJSON;
  $("#title").onchange = (e) => {
    state.spec.title = e.target.value;
    saver.schedule();
  };
  $("#basemap").onchange = (e) => setBasemapVisible(e.target.checked);
  $("#copylog").onclick = copySessionLog;

  const restored = restoreSession();
  map.on("moveend", () => {
    saver.schedule();
    updateReloadButton();
  });
  addEventListener("pagehide", () => saver.flush());

  captureErrors();
  setContext("page", location.href);
  setContext("browser", navigator.userAgent);
  setContext("basemap", basemapError ? `unavailable (${basemapError})` : BASEMAP_STYLE_URL);
  onModelReply(({ model, input, raw, ms, usage }) =>
    logEvent("model", `${model}, ${(ms / 1000).toFixed(1)}s${usage ? `, ${usage}` : ""}, input: ${JSON.stringify(input)}\nraw reply:\n${raw}`));

  const gpu = await webgpuStatus();
  if (gpu.ok) await preferCachedModel(gpu.f16);
  setContext("gpu", gpu.ok ? `${gpu.gpu || "unknown"}${gpu.f16 ? ", shader-f16" : ", no shader-f16"}` : `unavailable: ${gpu.reason}`);
  say("sys", gpu.ok
    ? `WebGPU available${gpu.gpu ? ` (${gpu.gpu})` : ""}. Describe a map, e.g. “draw a basemap with the Kitchener-Waterloo civic boundaries and its transit routes”. The model downloads on first use.`
    : `${gpu.reason} Chat needs a hardware GPU through WebGPU (recent Chrome/Edge). Manual controls below still work.`, { keep: false });
  state.catalog = await loadCatalog();
  await mapReady;
  renderPanel();
  if (restored && state.spec.layers.length) {
    say("sys", `Restored your map from before the reload; re-reading ${state.spec.layers.length} layer(s)…`, { keep: false });
    if (await resolveArea()) await fetchLayers(state.spec.layers.map((l) => l.id));
    setBusy(false);
  }
}

boot().catch((e) => say("sys", `Startup error: ${e.message}`));
