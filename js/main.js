import "./pages/provenance.js";
import { loadCatalog, resolveFeature } from "./map/core/catalog.js";
import { neighbourCandidates } from "./shared/boundaries.js";
import { placement } from "./map/core/adjoin.js";
import { namesBrands, withBrands, loadBrandLists } from "./map/core/brands.js";
import { warmUp as warmData, warmLayer, fullShapes, smallFit, NAMES_URL, usingGoblin, takeTraffic, takeReadTime, sessionDownloads, fetchLayer, mapCountries, fetchOutline, describeQuery, progressDetail, layersDetail, findNamed, fromNameIndex, thingsIn, boundariesIn, findAddress, namedFeatures, containersAt, mallAt, adminLevelOf, bytesFor, isLight, readsFor, primeSize, sizeOf } from "./map/core/data.js";
import { PIN_COLOR, pinsGeoJSON, pinAt, pinName, pinTextIn, streetStart, numberLast, addressPrefix, addressMatches, pinNameIn, nameSuggestions, suggestionLines, withAreaPlaces, crossingIn, crossingPins } from "./map/core/pins.js";
import { summarize, summaryHTML, hitTest, headingOf } from "./map/core/featureinfo.js";
import { snapLine, tileClass } from "./map/core/snap.js";
import { searchPlaces, findPlaces, describePlace, warmPlaces, NEARBY_KM } from "./shared/places.js";
import { placeSlot, placesFirst, layerSuggestions } from "./map/core/placeslot.js";
import { interpret } from "./map/core/interpret.js";
import { isUndo, isStartOver, isAllOfThem } from "./map/core/parse.js";
import { mainBox, areaBox } from "./map/core/mainbox.js";
import { boxPolygon, unionBox, clipSteps, outsideArea, areaOutline, edgeLines, insideOnly, featureInArea, inArea, crosses, plainBox, boxWidth } from "./shared/area.js";
import { pause, inSlices } from "./shared/pause.js";
import { labelGeoJSON, labelColor, backdropAreas, labelText, mergeLines, ownColor } from "./map/core/labels.js";
import { corridors, corridorsSteps, sideBySide, nearLines, gathered, steady } from "./map/core/bundle.js";
import { joinPieces } from "./map/core/joined.js";
import { markDirections } from "./map/core/direction.js";
import { measure } from "./shared/measure.js";
import { createSampler, browserTileLoader, profile, profileSVG, TERRAIN_CREDIT, TERRAIN_URL } from "./map/core/elevation.js";
import { steepShare, shading, STEEP_SHARE } from "./map/core/relief.js";
import { byZoom, zoomFactor, ARROWS_FROM, ROUTES_FROM } from "./map/core/zoom.js";
import { thin, thins, SHOWN } from "./map/core/thin.js";
import { areaMarkers, dottedAt, DOTTED, markerSize, marksSmallAreas, withAreaColours } from "./map/core/markers.js";
import { LABEL_SIZE, featureRef, withoutExcluded, isStopLayer, routeStops, emptySpec, describeArea, describeLayer, setConcept, featureToLayer, syncCounter, isUnsure, alternativesFor, applyAlternative, applyActions, layerKey } from "./map/core/spec.js";
import { filterTest, OP_WORDS, describeFilter, addFilter, filterCard, toggleValue, setMatch } from "./map/core/where.js";
import { formatTags } from "./map/core/catalog.js";
import { logEvent, setContext, captureErrors, formatLog, snapshotLog, restoreLog, clearLog } from "./map/core/sessionlog.js";
import { openMapStore, migrateLegacy } from "./map/core/mapstore.js";
import { mapRows, byPlace, filterMaps, RECENT_MAPS } from "./map/core/mapslist.js";
import { drawThumb } from "./map/core/thumb.js";
import { exportGeoJSON } from "./map/core/geojsonexport.js";
import { newId, isId } from "./map/core/ids.js";
import { mapHash as mapHashOf, readMapHash } from "./map/core/maphash.js";
import { heatRadius, heatIntensity, heatColor, HEAT_OPACITY, pointOf } from "./map/core/heat.js";
import { levelAt } from "./map/core/dots.js";
import { buildSVG, legendSize, creditLines, creditsHeight, swatchSVG, layerKind, swatchColors, legendSubRows, fillOpacity, drawOrder, subRowKind } from "./map/core/svg.js";
import { NUMBER_COLORS, applyStyleFields, applyLater, standIns, ownColoured, colorables, fieldByKey, pluginCredits, slopeOf, placesOfKind, fitFields, filterChoices, summaryLines, sourceChoices, emptyNote, restyleForSource, takeStepTimes } from "./map/plugins/index.js";
import { nearestLine, lineDistance } from "./map/core/nearline.js";
import { createLoading } from "./map/core/loading.js";
import { createProgress } from "./map/core/progress.js";
import { streetsNear } from "./map/core/streets.js";
import { shareLink, isShareHash, specFromHash } from "./map/core/sharelink.js";
import { askOf } from "./map/core/ask.js";
import { setupSheet, showPane, refresh as refreshSheet, isNarrow, sheetCover } from "./map/core/sheet.js";
import { layerSummary, sortItems, sizeSorts, popSorts, bboxOf, pointOn, inBox, thingCount } from "./map/core/layerbar.js";
import { nearestWalk, walkLine } from "./map/core/distance.js";
import { startCenter } from "./map/core/start.js";
import { buildGraph, distancesFrom, walkTo } from "./map/core/routing.js";
import { ofmWalkways, OFM_GRAPH } from "./map/core/ofmways.js";
import { offerKind, selfKind, cutThings, cutAreas, areaCandidates, offers, completedBy, findCandidates, placeCache, withoutNested, MIN_COMPLETED } from "./map/core/expand.js";
import { formatLength, formatArea } from "./shared/measure.js";
import { offerFor, loadChoice, restOutline, isBig, BIG_BYTES, readParts, countOf, kmBetween, heldWith, cardOn } from "./map/core/parts.js";
import { downtownOf, circlePart, circleOutline, resized, MIN_KM, MAX_KM } from "./map/core/downtown.js";
import { manyCorners, firstZoom, inDetail, sentDetail, moreDetail, addDetail, inBatches, shapeAt } from "./pages/detail.js";
import { forMap, fullProperties } from "./map/core/mapdata.js";
import { coarseIn, withShapes, metresPerPixel } from "./map/core/coarse.js";
import { nameSearch } from "./map/core/namesearch.js";

// Room around an area fitted to the map; on phones, above the sheet.
const fitPadding = () => ({ top: 20, left: 20, right: 20, bottom: 20 + sheetCover() });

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

// A row's bar of shares (a ski area's runs by colour: js/map/plugins/skiarea/).
const barEl = (bar) => {
  const total = bar.reduce((a, b) => a + b.n, 0);
  return el("span", { class: "mix" }, ...bar.map((b) => el("span", { style: `flex:${Math.round(b.n)};background:${b.color}`, title: `${b.label}: ${Math.round((100 * b.n) / total)}%` })));
};

const state = {
  catalog: null,
  brandLists: null, // a promise of data/brand-lists.json (js/map/core/brands.js), or of null
  spec: emptySpec(),
  data: new Map(), // layerId -> GeoJSON FeatureCollection
  status: new Map(), // layerId -> string
  outlines: new Map(), // place osm id -> its boundary geometry, or null if it has none
  busy: false,
  chat: [], // {who, text}: chat messages kept across reloads
  history: [], // {spec, text}: the map before each chat change, for undo (not kept across reloads)
  least: new Map(), // layer id -> { least, box }: only its areas of `least` m² or more are loaded (js/map/core/data.js leastFor, #1242), and the smaller ones in `box`, if any
  fields: new Map(), // layer id -> the facts its plugins add (js/map/plugins/), as resolved for its area
  mapId: null, // the open map's id (js/map/core/ids.js); in the address as #m=… once it's saved
  editing: null, // the id of the layer being edited (its ✎ on the legend, or Edit in its panel)
  inspecting: null, // the id of the layer in the panel right of the map (from the legend)
  sideTab: null, // what that panel shows: "layer", "pins" or "here" (or nothing: closed)
  here: null, // what's here (right-click): { at }, while its tab is open
};

// ---------- your maps (js/map/core/mapstore.js) ----------
// Every map is kept in this browser as you work, under its id. A map is
// kept once there's something to keep: a layer, a pin or something said.
// Saves are debounced; a view or log alone doesn't count as a change.
let store = null; // set in boot
const lastSaved = { spec: null, chat: null }; // JSON of what was last saved; spec null: never saved
let saveTimer = null;
const worthKeeping = () => state.spec.layers.length > 0 || state.spec.pins?.length > 0 || state.chat.some((m) => m.who === "user");
// The address's #m=…: the map's id and the view (js/map/core/maphash.js).
const mapHash = (id) => mapHashOf(id, currentView());
// (Kept up to date as the map moves: each move saves the map, and saving sets it.)
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!store || !state.mapId) return;
  if (lastSaved.spec === null && !worthKeeping()) return;
  const spec = JSON.stringify(state.spec);
  const chat = JSON.stringify(state.chat);
  const parts = { view: currentView(), log: snapshotLog() };
  const pic = takeThumb();
  if (pic) parts.thumb = pic;
  if (spec !== lastSaved.spec) Object.assign(parts, { spec: state.spec, area: describeArea(state.spec) });
  if (chat !== lastSaved.chat) parts.chat = state.chat;
  lastSaved.spec = spec;
  lastSaved.chat = chat;
  store.save(state.mapId, parts).catch((e) => logEvent("error", `saving the map: ${e.message}`));
  if (location.hash !== mapHash(state.mapId) && !isShareHash(location.hash)) history.replaceState(null, "", location.pathname + location.search + mapHash(state.mapId));
}
// A small picture of the map for the maps list (js/map/core/thumb.js): its layers
// on its area, drawn again when they change (the spec, or a layer's data read
// in) and as the map is saved, so as it's left too.
const THUMB_W = 160, THUMB_H = 100;
const thumb = { id: null, sig: null };
function takeThumb() {
  if (state.busy) return null;
  const sig = JSON.stringify([state.spec.layers.map((l) => [l.id, l.style]), state.spec.pins, state.spec.bbox, [...state.data].map(([id, g]) => [id, g?.features?.length])]);
  if (thumb.id === state.mapId && thumb.sig === sig) return null;
  // Framed on its places (their main parts: js/map/core/mainbox.js), else what's on it, else the view.
  const places = state.spec.places.filter((p) => typeof p !== "string" && mainBox(p));
  const bounds = plainBox((places.length && unionBox(places.map(mainBox))) || dataBox() || viewBox());
  if (!bounds) return null;
  const c = document.createElement("canvas");
  c.width = THUMB_W * 2;
  c.height = THUMB_H * 2;
  try {
    drawThumb(c.getContext("2d"), { bounds, width: c.width, height: c.height, area: areaGeometry(), layers: state.spec.layers.map((l) => ({ ...l, geojson: state.data.get(l.id) })), pins: state.spec.pins || [] });
  } catch (err) { logEvent("error", `map picture: ${err.message}`); return null; }
  let url = c.toDataURL("image/webp", 0.8);
  if (!url.startsWith("data:image/webp")) url = c.toDataURL("image/png"); // (no webp encoder: Safari)
  Object.assign(thumb, { id: state.mapId, sig });
  return url;
}
// The box of the layers' data, for a map with no area.
function dataBox() {
  let box = null;
  for (const g of state.data.values()) for (const f of g?.features || []) {
    if (f.properties?._outside) continue;
    const fb = f.bbox || geomBox(f.geometry);
    if (fb) box = box ? unionBox([box, fb]) : fb;
  }
  for (const p of state.spec.pins || []) box = box ? unionBox([box, [p.lng, p.lat, p.lng, p.lat]]) : [p.lng, p.lat, p.lng, p.lat];
  return box;
}
function geomBox(g) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => { if (typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(walk); };
  if (g?.coordinates) walk(g.coordinates);
  return w <= e ? [w, s, e, n] : null;
}
function viewBox() {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}
const saver = { schedule() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }, flush: saveNow };

// Show a map: one from the store (m), or a new one (m null) with the given
// spec. Everything about the map before goes: its data, chat, undo, log.
function showMap(id, m, spec = emptySpec()) {
  state.mapId = id;
  state.spec = m ? { ...emptySpec(), ...m.spec } : spec;
  syncCounter(state.spec);
  state.data.clear();
  state.status.clear();
  state.editing = null;
  state.inspecting = null;
  state.history = [];
  state.chat = m ? m.chat : [];
  $("#log").replaceChildren();
  for (const c of state.chat) showMessage(c.who, c.text);
  clearLog({ context: false });
  if (m) restoreLog(m.log);
  lastSaved.spec = m ? JSON.stringify(state.spec) : null;
  lastSaved.chat = JSON.stringify(state.chat);
  if (m?.view?.center && Number.isFinite(m.view.zoom)) map.jumpTo(m.view);
  const hash = m ? mapHash(id) : "";
  if (location.hash !== hash && !isShareHash(location.hash)) history.replaceState(null, "", location.pathname + location.search + hash);
  logEvent("app", m ? `opened map ${id}` : `new map ${id}`);
}

// Open another of your maps.
async function switchMap(id) {
  if (state.busy || id === state.mapId) return;
  saveNow();
  const m = await store.get(id);
  if (!m) return say("sys", "That map isn't saved in this browser.", { keep: false });
  showMap(id, m);
  afterSwitch();
  if (state.spec.layers.length || state.spec.places.length) await timed("from opening the map", showWholeMap);
}

function afterSwitch() {
  renderPanel();
  renderMap();
  renderSide();
}

// ☰ → Your maps: the maps kept in this browser, to open, rename, copy or delete.
const MAX_MAP_ROWS = 300;
async function showMaps() {
  const dlg = $("#maps");
  saveNow();
  const close = () => dlg.close();
  dlg.querySelector("[data-act=close]").onclick = close;
  dlg.querySelector("[data-act=new]").onclick = () => { close(); newMap(); };
  dlg.onclick = (e) => e.target === dlg && close(); // a click outside
  for (const b of dlg.querySelectorAll("[data-sort]")) b.onclick = () => { setMapsSort(b.dataset.sort); renderMaps(); };
  const search = dlg.querySelector(".maps-search");
  search.value = "";
  search.oninput = () => renderMaps();
  // Esc empties the search first, and closes the list only once it's empty.
  search.onkeydown = (e) => { if (e.key === "Escape" && search.value) { e.preventDefault(); search.value = ""; renderMaps(); } };
  await renderMaps();
  if (!dlg.open) dlg.showModal();
  if (!isNarrow()) search.focus(); // (not on phones: the keyboard would cover the list)
}

// Newest first, or by place (js/map/core/mapslist.js byPlace); kept across visits.
const MAPS_SORT = "chat-map:maps-sort";
const mapsSort = () => { try { return localStorage.getItem(MAPS_SORT) === "place" ? "place" : "recent"; } catch { return "recent"; } };
const setMapsSort = (v) => { try { localStorage.setItem(MAPS_SORT, v); } catch {} };

async function renderMaps() {
  const list = $("#maps .maps-list");
  const all = await store.list();
  const sort = mapsSort();
  for (const b of $("#maps").querySelectorAll("[data-sort]")) b.setAttribute("aria-pressed", String(b.dataset.sort === sort));
  const act = (label, title, f) => el("button", { title, onclick: (e) => { e.stopPropagation(); f(); } }, label);
  const row = (m) => {
    const current = m.id === state.mapId;
    const { title } = m;
    return el("li", { class: current ? "current" : "", title: current ? "the map open now" : "open this map", onclick: () => { if (!current && !state.busy) { $("#maps").close(); switchMap(m.id); } } },
      thumbOf(m),
      el("div", { class: "mp-text" },
        el("div", { class: "mp-title" }, title, current ? el("span", { class: "mp-open" }, "open") : null),
        el("div", { class: "mp-sub muted" }, m.sub)),
      el("div", { class: "mp-acts" },
        act("Rename", "rename this map", () => renameMap(m.id, title)),
        act("Copy", "make a copy of this map", async () => { await store.duplicate(m.id); renderMaps(); }),
        act("Delete", "delete this map", () => deleteMap(m.id, title))));
  };
  const query = $("#maps .maps-search").value;
  const found = filterMaps(all, query);
  const shown = found.slice(0, MAX_MAP_ROWS);
  const rows = sort === "place"
    ? byPlace(shown).flatMap((g) => [el("li", { class: "mp-group muted" }, `${g.label} (${g.maps.length})`), ...mapRows(g.maps).map(row)])
    : mapRows(shown).map(row);
  if (found.length > MAX_MAP_ROWS) rows.push(el("li", { class: "more muted" }, `and ${found.length - MAX_MAP_ROWS} older`));
  if (all.length && !found.length) rows.push(el("li", { class: "more muted" }, `None of your ${all.length} maps match “${query.trim()}”.`));
  if (!all.length) rows.push(el("li", { class: "more muted" }, "No maps kept yet: a map is kept once it has a layer, a pin or something said."));
  endListHover();
  list.replaceChildren(...rows);
}

async function renameMap(id, was) {
  const t = prompt("Rename the map (leave empty for a title from its layers):", was);
  if (t === null) return;
  const apply = (spec) => {
    spec.titleSet = !!t.trim();
    spec.title = t.trim() || spec.layers.map((l) => l.label).join(", ") || emptySpec().title;
  };
  if (id === state.mapId) {
    apply(state.spec);
    renderPanel();
    saveNow();
  } else {
    const m = await store.get(id);
    if (!m) return;
    apply(m.spec);
    await store.save(id, { spec: m.spec });
  }
  renderMaps();
}

async function deleteMap(id, title) {
  if (!confirm(`Delete “${title}”? This can't be undone.`)) return;
  if (id === state.mapId) clearTimeout(saveTimer);
  await store.remove(id);
  if (id === state.mapId) {
    const next = (await store.list())[0];
    const m = next && (await store.get(next.id));
    const { places, bbox } = state.spec;
    if (m) showMap(next.id, m);
    else showMap(newId(), null, { ...emptySpec(), places, bbox });
    afterSwitch();
    if (m && (state.spec.layers.length || state.spec.places.length)) timed("from opening the map", showWholeMap);
  }
  renderMaps();
}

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
const LABEL_ITALIC = ["Noto Sans Italic"];
// Hillshading goes over the basemap's ground (land, water, parks) and under
// its roads, buildings and labels: before its first layer of lines or labels.
const shadeBefore = baseStyle.layers.find((l) => l.type === "line" || l.type === "symbol")?.id;

const map = new maplibregl.Map({
  container: "map",
  center: startCenter(document.querySelector('meta[name="near"]')?.content), // (a saved map's view, once opened, over it)
  zoom: 11,
  attributionControl: false, // ours, below: it also credits the timetables

  style: baseStyle,
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
map.addControl(new maplibregl.ScaleControl(), "bottom-left");

// Full attribution where there is room; MapLibre folds it into an "i" when
// the map is under 640px wide. The basemap's credits come from its style;
// added to them, the feeds whose timetables the drawn routes use, each
// linked to its page (js/map/plugins/transit/gtfs.js feedPage). Remade when those change.
let attribution = null;
let creditsShown = null;
let terrainUsed = false; // a height profile has been shown: credit Mapterhorn
const steepShares = new Map(); // area box → share of it that's steep, or a promise of it (see checkRelief)
function setCredits() {
  const parts = [];
  // Plugins' sources (js/map/plugins/): the timetables behind the routes drawn.
  for (const c of pluginCredits(state.spec.layers.map((l) => ({ style: l.style, geojson: state.data.get(l.id) })))) {
    parts.push(`${escText(c.group)}: ${c.names.map((n) => (/^https?:\/\//i.test(n.url || "") ? `<a href="${escAttr(n.url)}" target="_blank" rel="noopener">${escText(n.name)}</a>` : escText(n.name))).join(", ")}`);
  }
  if (shadingOn()) parts.push(`Terrain: ${TERRAIN_CREDIT}`);
  else if (terrainUsed) parts.push(`Heights: ${TERRAIN_CREDIT}`); // once a profile has been shown
  const html = parts.join(" · ");
  if (html === creditsShown) return;
  creditsShown = html;
  if (attribution) map.removeControl(attribution);
  attribution = new maplibregl.AttributionControl(html ? { customAttribution: html } : {});
  map.addControl(attribution);
}
const escText = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const escAttr = (s) => escText(s).replace(/"/g, "&quot;");
setCredits();

function setBasemapVisible(on) {
  for (const l of basemapLayers) map.setLayoutProperty(l.id, "visibility", on ? l.visibility : "none");
}
let mapLoaded = false;
const mapReady = new Promise((r) => map.on("load", () => r((mapLoaded = true))));

// A layer's colour, as a MapLibre expression: its features' own where it's
// drawn in them (a plugin field's class, js/map/plugins/; or each route's OSM
// colour, where valid), else its colour.
function drawColor(style) {
  if (style.colorBy) return ["to-color", ["coalesce", ["get", "_c"], style.color]];
  if (style.routeColors) return ["to-color", ["coalesce", ["get", "colour"], ["get", "_colour"]], style.color];
  return style.color;
}

// Dots' size by zoom, as a MapLibre expression: none for a dot whose level
// isn't shown at that zoom (fewer per dot zoomed in, js/map/core/dots.js).
function dotRadius(fc) {
  const size = (z) => Math.round((z <= 9 ? 1.2 : z >= 18 ? 4 : z <= 12 ? 1.2 + ((z - 9) * 0.5) / 3 : z <= 15 ? 1.7 + ((z - 12) * 1.1) / 3 : 2.8 + ((z - 15) * 1.2) / 3) * 100) / 100;
  const p = fc.features.find((f) => f.properties?.lvs)?.properties;
  const at = (z) => (p ? ["case", ["<=", ["get", "_lv"], levelAt(z, p.zf, p.lvs.length)], size(z), 0] : size(z));
  const stops = [];
  for (let z = 9; z <= 18; z++) stops.push(z, at(z));
  return ["step", ["zoom"], at(8), ...stops];
}

let highlighted = null; // the hovered thing, see highlight()
let listHover = false; // highlighted from the layer's list, see hoverItem()
let hoverSet = null; // what of it, when it's more than one thing: refsSet()
let listMatches = null; // the things the layer's list is filtered to, highlighted while nothing's hovered: { base, refs, key }; see setListMatches()
// The opacities a layer was drawn with (renderMap), to put back after a highlight.
const drawnOpacity = new Map();
// A source's data, sent to the map only if it isn't what was sent last: each
// sending has MapLibre tile it again (a layer's 10,000 bus route pieces, each time
// another layer is read). Added if it isn't there, with `add`.
function sendData(id, data, { add = false, drawn = null, landing = null } = {}) {
  const src = map.getSource(id);
  if (!src && !add) return;
  const json = JSON.stringify(data);
  if (src && sentData.get(id) === json) return false;
  if (drawn) data = drawn(data); // (what's sent, if it isn't all that's compared)
  if (src) { const landed = src.setData(data, !!landing); landing?.push(landed); } // (drawn by then, if that's waited for)
  else map.addSource(id, { type: "geojson", data });
  sentData.set(id, json);
  return true;
}
// A layer's features to the map: a big one's with only the detail to see all of it at once
// (js/pages/detail.js), and more round the view after (detailView).
const details = new Map(); // layer id -> what's been sent of it (sentDetail)
function sendLayer(id, fc, opts) {
  const src = "u:" + id;
  if (!manyCorners(fc)) { details.delete(id); return sendData(src, forMap(fc), opts); }
  const zoom = firstZoom(fc);
  // (With the view's detail at once: sent after, it's drawn without for a moment.)
  const drawn = (data) => {
    const sent = sentDetail(fc, zoom);
    details.set(id, sent);
    const features = [...data.features];
    for (const { id: i, newGeometry } of moreDetail(fc, sent, mapView(), map.getZoom())) features[i] = { ...features[i], geometry: newGeometry };
    return { ...data, features };
  };
  sendData(src, forMap(inDetail(fc, zoom)), { ...opts, drawn });
  if (!details.has(id)) details.set(id, sentDetail(fc, zoom));
  details.get(id).fc = fc; // (the same as was sent, if it's another: a filter put on and off)
}
// Routes side by side are drawn from ROUTES_FROM in, zoomed out their streets instead (streetsOf;
// the mouse finds the routes by those, routeOn). Each time a source is sent more, MapLibre cuts
// all of it into tiles again, and all of Europe's trains are more than a page has memory for:
// so of the routes only what's near the view is laid out and sent (nearView), when they're
// seen. Till they've come (routesDue), the streets are still what's drawn.
const routesDue = new Set(); // layer ids
const unseen = (id) => drawnBundled.has(id) && (map.getZoom() < ROUTES_FROM || routesDue.has(id));
const streetsTo = (id) => (routesDue.has(id) ? 24 : ROUTES_FROM);
function setDue(id, due) {
  if (routesDue.has(id) === due) return;
  if (due) routesDue.add(id); else routesDue.delete(id);
  for (const part of ["corr", "outfar"]) if (map.getLayer(`u:${id}:${part}`)) map.setLayerZoomRange(`u:${id}:${part}`, 0, streetsTo(id));
  if (map.getLayer(`u:${id}:line`)) map.setPaintProperty(`u:${id}:line`, "line-opacity", routesOpacity(1, id));
}
// Routes in their own colours: side by side, and the streets they run on (js/map/core/bundle.js).
const streetsKey = (id) => `${id}:corridors`; // (its source's too, after "u:")
function sendRoutes(id, fc, opts) {
  sendNear(id, fc, opts);
  streetsDue.add(id);
  sendStreets(opts);
}
// What's near the view: as much round its middle as two maps across show at ROUTES_FROM,
// however far in it is, so that zooming out finds them there; and all of it, tilted (or, over the
// date line, all the way round).
const nearBoxes = new Map(); // layer id -> the box its routes were last sent for
function nearView() {
  const { lng, lat } = map.getCenter(), { clientWidth: w, clientHeight: h } = map.getContainer();
  const x = (w * 360) / (512 * 2 ** ROUTES_FROM), y = (h * 360 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** ROUTES_FROM);
  const v = mapView(), e = Math.max(lng + x, v[2]), west = Math.min(lng - x, v[0]), round = west < -180 || e > 180;
  return [round ? -Infinity : west, Math.min(lat - y, v[1]), round ? Infinity : e, Math.max(lat + y, v[3])];
}
function sendNear(id, fc, opts) {
  const seen = map.getZoom() >= ROUTES_FROM, box = nearView();
  const drawn = seen ? forMap(gathered(sideBySide(nearLines(fc, box)))) : forMap({ ...fc, features: fc.features.filter((f) => !/LineString/.test(f.geometry?.type)) });
  if (seen) nearBoxes.set(id, box); else nearBoxes.delete(id);
  details.delete(id);
  drawnBundled.set(id, drawn);
  sendData("u:" + id, drawn, opts);
  if (!seen) setDue(id, true);
  else if (!opts?.landing) setDue(id, false); // (else: once it's there)
}
// The routes for a view moved past those sent, or zoomed in to where they're seen.
async function routesView() {
  const v = mapView(), seen = map.getZoom() >= ROUTES_FROM;
  for (const id of drawnBundled.keys()) {
    const b = nearBoxes.get(id), fc = state.data.get(id);
    if (!fc) continue;
    if (!seen) { if (b) { setDue(id, true); nearBoxes.delete(id); redrawHighlight(id); } continue; }
    if (b && b[0] <= v[0] && b[1] <= v[1] && b[2] >= v[2] && b[3] >= v[3]) { setDue(id, false); continue; }
    await routesNear(id, fc);
  }
}
async function routesNear(id, fc) {
  const landing = [];
  sendNear(id, fc, { landing });
  await Promise.all(landing);
  if (nearBoxes.has(id)) setDue(id, false);
  redrawHighlight(id);
}
// (What's highlighted is a copy of what was drawn.)
const redrawHighlight = (id) => { if (hoverShown.has(id)) drawHighlight(...lastHighlight); };
// A big layer's features worked out again, to the map: only what changed, as the view needs, some
// at a time. What's then drawn, each feature in the place it had, and when it's all there.
const pouring = new Map(); // details' key -> the last of these for it
function sendChanged(key, fresh) {
  const sent = details.get(key), src = map.getSource("u:" + key);
  if (!sent?.fc || !src) return null;
  const { fc: drawn, gone } = steady(fresh, sent.fc);
  sent.fc = drawn;
  for (const i of gone) sent.shapes[i] = drawn.features[i].geometry;
  const add = addDetail(drawn, sent), update = moreDetail(drawn, sent, mapView(), map.getZoom());
  sentData.delete("u:" + key); // (no longer what's there)
  // (Each once the last is in: MapLibre packs what's waiting as one.)
  const landed = (pouring.get(key) || Promise.resolve()).then(async () => {
    for (const some of inBatches(gone, add, update)) {
      if (details.get(key) !== sent || map.getSource("u:" + key) !== src) return;
      await src.updateData(some, true);
    }
  }).catch((err) => console.warn("routes:", err));
  pouring.set(key, landed);
  return { drawn, landed };
}
// Some of its routes' whole shapes came: those near the view are laid out again, and the streets
// worked out again, in turns with the rest of the page (a big layer's take most of a second).
// Till then they're as they were.
const resending = new Map(); // layer id -> the last of these for it
const resendRoutes = (id, fc) => {
  const turn = (resending.get(id) || Promise.resolve()).then(() => resend(id, fc)).catch((err) => { if (err.name !== "AbortError") console.warn("routes:", err); });
  resending.set(id, turn);
  return turn.finally(() => { if (resending.get(id) === turn) resending.delete(id); });
};
async function resend(id, fc) {
  const wanted = () => drawnBundled.has(id) && state.data.get(id) === fc;
  if (!wanted()) return;
  if (map.getZoom() >= ROUTES_FROM) await routesNear(id, fc);
  const signal = { throwIfAborted() { if (!wanted()) throw new DOMException("drawn again", "AbortError"); } };
  // (The shapes as they are now: more may come meanwhile, for the next turn.)
  const now = { ...fc, features: fc.features.map((f) => ({ ...f })) }, shapes = shapesOf(now), landing = [];
  const streets = await inSlices(corridorsSteps(now), signal);
  corridorCache.set(fc, { data: streetsOf(streets, now), shapes });
  streetsDue.add(id);
  sendStreets({ landing });
  await Promise.all(landing);
}
// The streets, once they're to be seen: a big layer's as its other shapes are, with the detail to
// see all of them, and more round the view.
const streetsDue = new Set(); // layer ids
function sendStreets(opts) {
  for (const id of streetsDue) {
    const key = streetsKey(id), fc = state.data.get(id);
    if (map.getSource("u:" + key) && map.getZoom() >= streetsTo(id)) continue;
    streetsDue.delete(id);
    if (!fc) continue;
    const data = corridorSource(fc, id);
    if (map.getSource("u:" + key) && details.get(key)?.fc === data) continue;
    const changed = sendChanged(key, data);
    if (!changed) { sendLayer(key, data, opts); continue; }
    corridorCache.get(fc).data = changed.drawn;
    opts?.landing?.push(changed.landed);
  }
}
// Which of a crowded layer's dots show at which zoom (js/map/core/thin.js), worked out when
// what's on the layer changes (its filters too: things are shared between those).
const thinned = new Map(); // layer id -> the FeatureCollection it was last worked out for
function thinLayer(id, fc) {
  if (thinned.get(id) === fc) return;
  thinned.set(id, fc);
  thin(fc);
}
// The big layers' shapes round the view that need more detail there.
function detailView() {
  const b = map.getBounds();
  for (const [id, sent] of details) {
    const [of, streets] = id.split(":"), fc = streets ? sent.fc : state.data.get(id), src = map.getSource("u:" + id);
    if (!fc || !src) { details.delete(id); continue; }
    if (streets && map.getZoom() >= streetsTo(of)) continue;
    if (fc !== sent.fc) continue; // (changed, and not drawn yet: renderMap's to send)
    const update = moreDetail(fc, sent, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], map.getZoom());
    if (update.length) src.updateData({ update });
  }
}
const sentData = new Map(); // source id -> its data as last sent, as JSON

// A layer as the map has it or as it's asked for, comparable: keys in order, no undefined.
const layerJSON = (l) => JSON.stringify(l, (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().filter((x) => v[x] !== undefined).map((x) => [x, v[x]])) : v));

function renderMap() {
  highlighted = null; // the layers are made afresh, unhighlighted
  drawnOpacity.clear();
  setCredits();
  renderShading();
  // Stops shown for the routes drawn: the routes may have changed.
  for (const l of state.spec.layers) if (isStopLayer(l) && state.data.has(l.id)) refilter(l);
  // The layers ("u:…") are made below as if afresh, and then only those that differ
  // from what the map has are replaced: one added again has MapLibre lay out its
  // source's tiles again (the basemap's too, for a goblin layer's shapes from them).
  const wanted = [];
  const addLayer = map.addLayer;
  map.addLayer = (layer, before) => (layer.id.startsWith("u:") ? (wanted.push([layer, before]), map) : addLayer.call(map, layer, before));
  try {
    drawLayers();
  } finally {
    map.addLayer = addLayer;
  }
  const style = map.getStyle();
  const had = new Map(style.layers.filter((l) => l.id.startsWith("u:")).map((l) => [l.id, layerJSON(l)]));
  const want = new Map(wanted.map(([l]) => [l.id, layerJSON(l)]));
  for (const [id, json] of had) if (want.get(id) !== json) map.removeLayer(id);
  for (const [layer, before] of wanted) {
    if (map.getLayer(layer.id)) map.moveLayer(layer.id, before);
    else addLayer.call(map, layer, before);
  }
  for (const id of Object.keys(style.sources)) {
    if (id.startsWith("u:") && !state.spec.layers.some((l) => id === "u:" + l.id || id === `u:${l.id}:labels` || id === `u:${l.id}:markers` || id === `u:${l.id}:corridors` || id === `u:${l.id}:hover` || id === `u:${l.id}:hovermk`)) {
      map.removeSource(id);
      sentData.delete(id);
      thinned.delete(id.slice(2));
    }
  }
  renderPins();
  if (listMatches && !tagPinned) highlight(null); // the list's filter, on the layers made afresh
  shapesView(); // huge areas in view drawn coarser than a pixel: their shapes
}

// renderMap's layers, each source's data and its map layers.
function drawLayers() {
  // Shaded areas (choropleths) under the other layers (js/map/core/svg.js drawOrder).
  for (const l of drawOrder(state.spec.layers)) {
    const src = "u:" + l.id;
    const raw = state.data.get(l.id) || { type: "FeatureCollection", features: [] };
    // Coloured by a plugin's field (js/map/plugins/): each feature's colour, width and order.
    applyStyleFields(raw, l.style, state.fields.get(l.id));
    // Routes in their own colours share streets side by side (js/map/core/bundle.js).
    const bundled = l.style.routeColors && !l.style.colorBy && l.tags.type === "route";
    // (Only what the styles read: js/map/core/mapdata.js. featureAt finds the rest.)
    if (!bundled) thinLayer(l.id, raw);
    if (bundled) sendRoutes(l.id, raw, { add: true });
    else { drawnBundled.delete(l.id); nearBoxes.delete(l.id); routesDue.delete(l.id); sendLayer(l.id, raw, { add: true }); }
    hoverSources(l.id);
    const { color, width, dash, fill, visible, colorBy } = l.style;
    // Each route in its own OSM colour, where it has a valid one, or in its
    // class's colour, wider or on top as the class says (applyStyleFields).
    const lineColor = drawColor(l.style);
    const pointColor = lineColor;
    const ranked = colorBy && fieldByKey(colorBy, state.fields.get(l.id))?.order === "classes";
    const sortKey = ranked ? { "line-sort-key": ["coalesce", ["get", "_rank"], 0] } : {};
    const widened = !!colorBy && raw.features.some((f) => f.properties._widen !== undefined);
    // Sizes follow the zoom (js/map/core/zoom.js): f is the factor at a zoom.
    const lineWidthAt = (f) => (widened ? ["*", ["coalesce", ["get", "_widen"], 1], width * f] : width * f);
    // Zoomed out, the routes spread apart from one line (see corridors below).
    const offset = bundled ? { "line-offset": byZoom((f, z) => (z < ROUTES_FROM ? 0 : ["*", ["coalesce", ["get", "_slot"], 0], (width + 1) * f])) } : {};
    const vis = visible ? "visible" : "none";
    // Parts of lines outside the area (js/shared/area.js) are drawn thin and grey, as context.
    // (Nor a run's route where its pieces draw it: js/map/plugins/pistes/runs.js markCoveredRoutes.)
    const inside = ["all", ["!=", ["get", "_outside"], true], ["!=", ["get", "_hidden"], true]];
    // (Zoomed out, a crowded layer's dots nearly on top of one another: one of them.)
    const shown = thins(l.style) ? ["all", inside, SHOWN] : inside;
    const isPoly = ["all", shown, ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false]];
    // A heatmap (js/map/core/heat.js): its points as a density, so many per km² at
    // every zoom; nothing else of the layer is drawn.
    if (l.style.heat) {
      const top = fieldByKey(l.style.heat, state.fields.get(l.id))?.top || 1000;
      const lats = raw.features.map((f) => pointOf(f)?.[1]).filter(Number.isFinite);
      const lat = lats.length ? lats.reduce((a, b) => a + b, 0) / lats.length : map.getCenter().lat;
      map.addLayer({
        id: `u:${l.id}:heat`, type: "heatmap", source: src, filter: ["all", inside, ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false]],
        layout: { visibility: vis },
        paint: { "heatmap-weight": ["coalesce", ["get", "_w"], 0], "heatmap-radius": heatRadius(lat), "heatmap-intensity": heatIntensity(top, lat), "heatmap-color": heatColor(), "heatmap-opacity": HEAT_OPACITY },
      }, labelsBefore);
      continue;
    }
    // Areas behind lines (ski runs' areas): filled only (js/map/core/labels.js backdropAreas).
    const backdrop = backdropAreas(raw);
    // No border (l.style.outline false): areas filled only, if at all; with
    // neither, just their labels (and no dots for the small ones).
    const noBorder = backdrop || l.style.outline === false;
    const outside = {
      type: "line", filter: ["all", ["==", ["get", "_outside"], true], ["!=", ["get", "_hidden"], true]],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": OUTSIDE_COLOR, "line-width": byZoom((f) => Math.max(1, width * f * 0.6)) },
    };
    map.addLayer({ ...outside, id: `u:${l.id}:outside`, source: src, ...(bundled ? { minzoom: ROUTES_FROM } : {}) }, labelsBefore);
    // (Zoomed out, with the streets: streetsOf.)
    if (bundled) map.addLayer({ ...outside, id: `u:${l.id}:outfar`, source: `u:${l.id}:corridors`, maxzoom: streetsTo(l.id) }, labelsBefore);
    map.addLayer({
      id: `u:${l.id}:${backdrop ? "backdrop" : "fill"}`, type: "fill", source: src, filter: isPoly,
      layout: { visibility: fill ? vis : "none" },
      paint: { "fill-color": lineColor, "fill-opacity": fillOpacity(l.style) },
    }, labelsBefore);
    // Zoomed out, routes side by side are a tangle: one line per street
    // instead, wider the more routes run on it (js/map/core/bundle.js).
    if (bundled) {
      map.addLayer({
        id: `u:${l.id}:corr`, type: "line", source: `u:${l.id}:corridors`, maxzoom: streetsTo(l.id), filter: ["!=", ["get", "_outside"], true],
        layout: { visibility: vis, "line-join": "round", "line-cap": "round", "line-sort-key": ["get", "_n"] },
        paint: { "line-color": ["to-color", ["coalesce", ["get", "_colour"], color], color], "line-width": byZoom((f) => ["*", ["sqrt", ["get", "_n"]], width * f]) },
      }, labelsBefore);
    }
    map.addLayer({
      id: `u:${l.id}:line`, type: "line", source: src,
      filter: ["all", shown, ["match", ["geometry-type"], noBorder ? ["LineString", "MultiLineString"] : ["LineString", "MultiLineString", "Polygon", "MultiPolygon"], true, false]],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round", ...sortKey },
      // Shaded areas: thin white borders between them.
      paint: l.style.shade
        ? { "line-color": ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], "#ffffff", lineColor], "line-width": byZoom((f) => ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], Math.max(0.5, width * f * 0.4), lineWidthAt(f)]) }
        : { "line-color": lineColor, "line-width": byZoom(lineWidthAt), ...offset, ...(bundled ? { "line-opacity": routesOpacity(1, l.id) } : {}), ...(dash ? { "line-dasharray": [3, 2] } : {}) },
    }, labelsBefore);
    // The line under the mouse, drawn over the others (see highlight()).
    map.addLayer({
      id: `u:${l.id}:hl`, type: "line", source: `u:${l.id}:hover`, filter: ["all", ["!=", ["get", "_outside"], true], ["!", ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false]]],
      layout: { visibility: vis, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": lineColor, "line-width": byZoom((f) => (widened ? ["+", lineWidthAt(f), 2.5] : width * f + 2.5)), ...offset },
    });
    // Which way it goes (js/map/core/direction.js): lifts up, runs down, rivers, one-way roads.
    if (l.style.arrows) {
      map.addLayer({
        id: `u:${l.id}:arrows`, type: "symbol", source: src, minzoom: ARROWS_FROM,
        filter: ["all", inside, ["has", "_dir"], ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false]],
        layout: { visibility: vis, "symbol-placement": "line", "symbol-spacing": 70, "icon-image": ["concat", "arrow:", ["to-string", lineColor]], "icon-size": byZoom((f) => Math.max(0.6, (width * f) / 3)), "icon-rotate": ["case", ["==", ["get", "_dir"], -1], 180, 0], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
      }, labelsBefore);
    }
    map.addLayer({
      id: `u:${l.id}:pt`, type: "circle", source: src,
      filter: ["all", shown, ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false]],
      layout: { visibility: vis },
      // Dots (dot density, js/map/core/dots.js): many and small, unoutlined.
      paint: l.style.dots
        ? { "circle-color": pointColor, "circle-radius": dotRadius(raw), "circle-opacity": 0.85 }
        : { "circle-color": pointColor, "circle-radius": byZoom((f) => width * f + 1.5), "circle-stroke-color": "#fff", "circle-stroke-width": 1 },
    }, labelsBefore);
    // Areas too small to see at this zoom, as dots like the points (js/map/core/markers.js).
    const mk = `u:${l.id}:markers`;
    const mdata = withAreaColours(markerSource(raw, l.style));
    sendData(mk, mdata, { add: true });
    map.addLayer({
      id: `u:${l.id}:mk`, type: "circle", source: mk, filter: thins(l.style) ? ["all", DOTTED, SHOWN] : DOTTED,
      layout: { visibility: !fill && l.style.outline === false ? "none" : vis },
      // Dots (dot density, js/map/core/dots.js): many and small, unoutlined.
      paint: l.style.dots
        ? { "circle-color": pointColor, "circle-radius": dotRadius(raw), "circle-opacity": 0.85 }
        : { "circle-color": pointColor, "circle-radius": byZoom((f) => width * f + 1.5), "circle-stroke-color": "#fff", "circle-stroke-width": 1 },
    }, labelsBefore);
    // The point (or small area's dot) under the mouse: bigger, with a white
    // halo, over the others (see highlight()).
    const hlDot = { "circle-color": pointColor, "circle-radius": byZoom((f) => width * f + 5), "circle-stroke-color": "#fff", "circle-stroke-width": 3 };
    map.addLayer({ id: `u:${l.id}:hlpt`, type: "circle", source: `u:${l.id}:hover`, filter: ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false], layout: { visibility: vis }, paint: hlDot });
    map.addLayer({ id: `u:${l.id}:hlmk`, type: "circle", source: `u:${l.id}:hovermk`, filter: DOTTED, layout: { visibility: vis }, paint: hlDot });
    drawnMarkers.set(l.id, mdata);
  }
  // The scrim and the area's outline go over the layers just drawn.
  for (const id of ["scrim", "area"]) if (map.getLayer(id)) map.moveLayer(id, labelsBefore);
  // Labels, above everything. Where labels collide, the layer with fewer of
  // them wins (a few riding names over hundreds of parks): MapLibre places
  // the topmost symbol layer first, so add those last.
  const labelled = labelledLayers().sort((a, b) => b.data.features.length - a.data.features.length);
  for (const { l, data } of labelled) {
    const src = `u:${l.id}:labels`;
    sendData(src, data, { add: true });
    const vis = l.style.visible ? "visible" : "none";
    // Stand-in names (js/map/plugins/within) in italics: not OpenStreetMap's names.
    const text = { "text-field": ["get", "_text"], "text-font": ["case", ["has", "_standin"], ["literal", LABEL_ITALIC], ["literal", LABEL_FONT]], "text-size": l.style.labelSize || LABEL_SIZE, "text-max-width": 8 };
    const textColor = ownColoured(l.style) ? ["coalesce", ["get", "_lcolor"], labelColor(l.style.color)] : labelColor(l.style.color);
    const paint = { "text-color": textColor, "text-halo-color": "#fff", "text-halo-width": 1.5 };
    map.addLayer({
      id: `u:${l.id}:label`, type: "symbol", source: src, filter: ["!=", ["get", "_kind"], "line"],
      layout: { ...text, visibility: vis, "text-variable-anchor": ["left", "right", "top", "bottom"], "text-radial-offset": 0.6 },
      paint,
    });
    map.addLayer({
      id: `u:${l.id}:linelabel`, type: "symbol", source: src, filter: ["==", ["get", "_kind"], "line"],
      layout: { ...text, visibility: vis, "symbol-placement": "line", "symbol-spacing": 400 },
      paint,
    });
  }
}

// Arrows (see renderMap): a chevron pointing along the line, in its colour
// ("arrow:rgba(…)"), outlined in white, made when first wanted.
map.on("styleimagemissing", (e) => {
  if (!e.id.startsWith("arrow:") || map.hasImage(e.id)) return;
  const n = 24;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d");
  g.beginPath();
  g.moveTo(7, 5); g.lineTo(18, 12); g.lineTo(7, 19); g.lineTo(10, 12);
  g.closePath();
  g.lineJoin = "round";
  g.lineWidth = 2.5;
  g.strokeStyle = "#fff";
  g.stroke();
  g.fillStyle = e.id.slice("arrow:".length);
  g.fill();
  map.addImage(e.id, g.getImageData(0, 0, n, n));
});

// ---------- feature tags on hover ----------
// Hover a feature to see its OSM tags; click to pin the popup (to copy tags
// or follow the link), click elsewhere or press Esc to close it.
const tagPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: "340px", className: "tagpop" });
let tagPinned = false;
const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function featureAt(point) {
  if (!map.isStyleLoaded()) return null;
  const layers = map.getStyle().layers.map((l) => l.id).filter((id) => /^u:L\d+:(fill|line|pt|mk|label|linelabel|corr)$/.test(id) && !(/:line$/.test(id) && unseen(id.split(":")[1])));
  if (!layers.length) return null;
  const box = [[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]];
  const f = map.queryRenderedFeatures(box, { layers })[0];
  if (f && /:(label|linelabel|mk)$/.test(f.layer.id)) return refTarget(f);
  if (f && /:corr$/.test(f.layer.id)) return routeOn(f.layer.id.split(":")[1], point);
  // (The map has only what its styles read, js/map/core/mapdata.js: all its tags from the layer's data.)
  if (f) f.properties = fullProperties(state.data.get(f.layer.id.split(":")[1]), f.properties);
  if (f) return f;
  // In a backdrop area (a ski run's): the run in it.
  const backdrops = map.getStyle().layers.filter((l) => /^u:L\d+:backdrop$/.test(l.id)).map((l) => l.id);
  const area = backdrops.length ? map.queryRenderedFeatures(point, { layers: backdrops })[0] : null;
  return area ? lineInArea(area, point) : null;
}

// The route on a street, for routes not drawn themselves: the one nearest the mouse, of the
// layer's own shapes (those the map has aren't kept up while they're unseen).
const degreesPerPixel = () => 360 / (512 * 2 ** map.getZoom());
const lonLat = (point) => { const { lng, lat } = map.unproject(point); return [lng, lat]; };
const STREET_PX = 40; // more than half the widest street's line
function routeOn(lid, point) {
  const f = nearestLine(state.data.get(lid)?.features || [], lonLat(point), STREET_PX * degreesPerPixel());
  return f ? { ...f, layer: { id: `u:${lid}:line` } } : null;
}

// The line an area is the backdrop of: the one with its name, else the one
// nearest the mouse, of those reaching into the area's box.
function lineInArea(area, point) {
  const lid = area.layer.id.split(":")[1];
  const fc = state.data.get(lid);
  if (!fc) return null;
  const ref = `${area.properties["@type"]}/${area.properties["@id"]}`;
  const whole = fc.features.find((f) => `${f.properties["@type"]}/${f.properties["@id"]}` === ref && !f.properties._outside) || area;
  const pts = (g) => (g.type === "Polygon" ? g.coordinates.flat() : g.type === "MultiPolygon" ? g.coordinates.flat(2) : g.type === "LineString" ? g.coordinates : g.coordinates.flat());
  const box = (g) => pts(g).reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const [w, s, e, n] = box(whole.geometry);
  const lines = fc.features.filter((f) => /LineString/.test(f.geometry?.type) && !f.properties._outside && (([a, b, c, d]) => a <= e && c >= w && b <= n && d >= s)(box(f.geometry)));
  const name = labelText(whole.properties);
  let best = name && lines.find((f) => labelText(f.properties) === name);
  if (!best) {
    // Nearest, in screen px, from the mouse to a segment.
    let bestD = Infinity;
    for (const f of lines) {
      const parts = f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const part of parts) {
        const q = part.map((c) => map.project(c));
        for (let i = 1; i < q.length; i++) {
          const d = segmentDistance(point, q[i - 1], q[i]);
          if (d < bestD) { bestD = d; best = f; }
        }
      }
    }
  }
  return best ? { ...best, layer: { id: `u:${lid}:line` } } : null;
}
function segmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// A label or a small area's dot stands for its feature: the one it points
// to (_ref), as drawn by the layer's line, fill or point style, so hovering
// it does what hovering the feature does (popup, highlight).
const featuresByRef = new WeakMap();
function refTarget(label) {
  const lid = label.layer.id.split(":")[1];
  const fc = state.data.get(lid);
  if (!fc || !label.properties._ref) return null;
  if (!featuresByRef.has(fc)) featuresByRef.set(fc, new Map(fc.features.map((f) => [`${f.properties["@type"]}/${f.properties["@id"]}`, f])));
  const f = featuresByRef.get(fc).get(label.properties._ref);
  if (!f) return null;
  const style = /Line/.test(f.geometry.type) ? "line" : /Polygon/.test(f.geometry.type) ? "fill" : "pt";
  return { ...f, layer: { id: `u:${lid}:${style}` } };
}

const layerOf = (f) => state.spec.layers.find((l) => f.layer.id.startsWith(`u:${l.id}:`));
// Pinned (clicked), it offers to take the feature off its layer.
function tagsHTML(f, pinned) {
  const layer = layerOf(f);
  const html = summaryHTML(summarize(f.properties, { catalog: state.catalog, fields: (layer && state.fields.get(layer.id)) || [], colorBy: layer?.style.colorBy }), { head: layer ? escapeHTML(layer.label) : "" });
  const canExclude = pinned && layer && f.properties["@id"] !== undefined;
  return canExclude ? `${html}<button class="small fi-exclude" title="Leave this one off the map (undo-able; restore it from the layer on the legend)">Exclude from ${escapeHTML(layer.label)}</button>` : html;
}

// Hovering a thing (a bus route, a café, a park) draws it on top and fades
// the rest: a line thicker, to follow it through the network; a point bigger,
// with a halo; an area outlined (and its dot, where it's too small to see).
const FADED = 0.25;
function highlight(f) {
  const target = f && /:(line|fill|pt)$/.test(f.layer.id) && f.properties["@id"] !== undefined ? f : null;
  // A piece of a line split in OSM: every piece (js/map/core/joined.js).
  const joined = target?.properties._joined;
  // Nothing hovered: the things the layer's list is filtered to, if it is.
  const set = !target && (hoverSet || listMatches);
  const key = target ? `${target.layer.id} ${joined || `${target.properties["@type"]} ${target.properties["@id"]}`}` : set ? set.key : null;
  if (key === highlighted) return;
  highlighted = key;
  if (set) {
    const refs = new Set(set.refs);
    return drawHighlight(set.base, { pick: (p) => refs.has(`${p["@type"]}/${p["@id"]}`), marker: refs });
  }
  if (!target) return drawHighlight(null, {});
  const isPoint = target.layer.id.endsWith(":pt");
  const groups = joined ? joined.trim().split(" ").map((k) => ` ${k} `) : null;
  const id = target.properties["@id"], type = target.properties["@type"];
  const same = groups ? (p) => typeof p._joined === "string" && groups.some((k) => p._joined.includes(k)) : (p) => p["@id"] === id && p["@type"] === type;
  drawHighlight(target.layer.id.replace(/:[a-z]+$/, ""), {
    // Lines and areas (the line layer's highlight draws an area's outline too), or points.
    pick: same, only: isPoint ? "point" : "line",
    marker: !isPoint && !joined ? new Set([`${type}/${id}`]) : null,
  });
}

// Fades every layer but draws these of one (base: "u:L3") on top: its features `pick`
// takes (only its lines and areas' outlines, or only its points, if `only` says), and its
// small areas' dots (marker: their refs). No base: nothing faded. Drawn from sources of
// their own (hoverSources), not by filters on the layer's: a filter changed has MapLibre
// make its tiles again, every feature of them (a France of rivers' on every hover, #1145),
// and they queued up behind the mouse. And once a frame, however often it's asked.
const drawnBundled = new Map(); // layer id -> its routes side by side, as drawn (bundle.js)
const drawnMarkers = new Map(); // layer id -> its small areas' dots, as drawn
const NO_FEATURES = { type: "FeatureCollection", features: [] };
function hoverSources(lid) {
  for (const id of [`u:${lid}:hover`, `u:${lid}:hovermk`]) {
    if (map.getSource(id)) map.getSource(id).setData(NO_FEATURES); // (the layers made afresh: unhighlighted)
    else map.addSource(id, { type: "geojson", data: NO_FEATURES });
  }
  hoverShown.delete(lid);
  hoverDots.delete(lid);
}
const hoverShown = new Set(); // layer ids whose hover sources hold something
const hoverDots = new Set(); // layer ids whose hover dots hold some
let pendingHighlight = null, lastHighlight = [null, {}]; // (the last: drawn again with whole shapes)
function drawHighlight(base, opts) {
  lastHighlight = [base, opts];
  const first = !pendingHighlight;
  pendingHighlight = { base, opts };
  if (first) requestAnimationFrame(() => { const { base, opts } = pendingHighlight; pendingHighlight = null; applyHighlight(base, opts); });
}
function applyHighlight(base, { pick = null, only = null, marker = null }) {
  const lid = base?.slice(2);
  for (const shown of [...hoverShown]) {
    if (shown === lid) continue;
    map.getSource(`u:${shown}:hover`)?.setData(NO_FEATURES);
    if (hoverDots.delete(shown)) map.getSource(`u:${shown}:hovermk`)?.setData(NO_FEATURES);
    hoverShown.delete(shown);
  }
  if (lid && map.getSource(`u:${lid}:hover`)) {
    const isPt = (f) => /Point$/.test(f.geometry?.type || "");
    const keep = (f) => f.properties && pick(f.properties) && (!only || (only === "point") === isPt(f));
    const bundled = nearBoxes.has(lid) && drawnBundled.get(lid); // (zoomed out: whole, as the streets are)
    const features = (bundled || state.data.get(lid) || NO_FEATURES).features.filter(keep);
    map.getSource(`u:${lid}:hover`).setData(bundled ? { type: "FeatureCollection", features } : forMap({ features }));
    const dots = marker ? (drawnMarkers.get(lid) || NO_FEATURES).features.filter((f) => marker.has(f.properties?._ref)) : [];
    // (None, as before, not sent again: a layer of lines has no dots.)
    if (dots.length || hoverDots.has(lid)) map.getSource(`u:${lid}:hovermk`)?.setData({ type: "FeatureCollection", features: dots });
    if (dots.length) hoverDots.add(lid); else hoverDots.delete(lid);
    hoverShown.add(lid);
  }
  const fade = base ? FADED : 1;
  // (At once, not over MapLibre's 300 ms: a fade is every frame of the map drawn again.)
  const now = { duration: 0, delay: 0 };
  const setOpacity = (id, prop, v) => { map.setPaintProperty(id, `${prop}-transition`, now); map.setPaintProperty(id, prop, v); };
  for (const id of map.getStyle().layers.map((l) => l.id)) {
    const m = /^(u:L\d+):([a-z]+)$/.exec(id);
    if (!m) continue;
    const [, owner, part] = m;
    if (part === "line") setOpacity(id, "line-opacity", map.getLayer(`${owner}:corr`) ? routesOpacity(fade, owner.slice(2)) : fade);
    else if (part === "corr") setOpacity(id, "line-opacity", fade);
    // Faded from, and put back to, the opacity it was drawn with: read before
    // it's first faded, never after (else the faded one sticks).
    else if (part === "fill") setOpacity(id, "fill-opacity", drawnOpacityOf(id, "fill-opacity") * fade);
    else if ((part === "pt" || part === "mk") && map.getLayer(id).type === "circle") {
      setOpacity(id, "circle-opacity", drawnOpacityOf(id, "circle-opacity") * fade);
      setOpacity(id, "circle-stroke-opacity", fade);
    }
  }
}

/**
 * The things the layer's list is filtered to (by its text or a
 * breakdown's entries), drawn as hovering one is, all at once, while
 * nothing is hovered; null when it isn't filtered.
 */
// Some of a layer's things, to highlight together (drawn by highlight()).
function refsSet(l, features, why) {
  const refs = [...new Set(features.map((f) => `${f.properties["@type"]}/${f.properties["@id"]}`))];
  return { base: `u:${l.id}`, refs, key: `${why} u:${l.id} ${refs.join(" ")}` };
}
function setListMatches(l, items) {
  const next = items ? refsSet(l, items.flatMap((it) => it.features), "list") : null;
  if ((next?.key ?? null) === (listMatches?.key ?? null)) return;
  listMatches = next;
  if (!listHover && !tagPinned) highlight(null);
}
function drawnOpacityOf(id, prop) {
  const k = `${id} ${prop}`;
  if (!drawnOpacity.has(k)) drawnOpacity.set(k, map.getPaintProperty(id, prop) ?? 1);
  return drawnOpacity.get(k);
}

// A hover is sticky (#987): kept while the pointer is a few px further from the thing
// than it takes to hover it, as it slips between routes side by side, or the map,
// redrawn for the highlight, a moment finds nothing; and let go only once nothing has
// been under the pointer for a moment. A click's is what's under it.
const HOVER_KEEP_PX = 10, HOVER_LET_GO_MS = 100;
let hoveredF = null, letGo = null;
const sameThing = (a, b) => a && b && a.layer.id === b.layer.id && a.properties["@type"] === b.properties["@type"] && String(a.properties["@id"]) === String(b.properties["@id"]);
// What a hover at `point` is of: a feature, null (nothing) or undefined (the last, kept a
// moment, and nothing to change).
function hoveredAt(point) {
  let f = featureAt(point);
  if (!f && hoveredF && map.getLayer(hoveredF.layer.id)) {
    const p = HOVER_KEEP_PX, box = [[point.x - p, point.y - p], [point.x + p, point.y + p]];
    const near = unseen(hoveredF.layer.id.split(":")[1]) && hoveredF.geometry ? lineDistance(hoveredF.geometry, lonLat(point), p * degreesPerPixel()) < Infinity
      : map.queryRenderedFeatures(box, { layers: [hoveredF.layer.id] }).some((g) => sameThing(g, hoveredF));
    if (near) f = hoveredF;
  }
  if (f) { clearTimeout(letGo); letGo = null; hoveredF = f; return f; }
  if (!hoveredF) return null;
  if (!letGo) letGo = setTimeout(() => { letGo = null; hoveredF = null; if (!tagPinned) { highlight(null); tagPopup.remove(); map.getCanvas().style.cursor = ""; } }, HOVER_LET_GO_MS);
  return undefined;
}
function showTags(e, pin) {
  // While a big place's parts are being picked, the map picks them.
  if (partsOffer?.picking && map.getLayer("parts:fill")) {
    const hit = map.queryRenderedFeatures(e.point, { layers: ["parts:fill"] })[0];
    map.getCanvas().style.cursor = hit ? "pointer" : "";
    if (hit && pin) partsOffer.toggle(hit.properties.osm);
    if (hit) return;
  }
  const pi = pinIndexAt(e.point);
  if (pi >= 0) {
    map.getCanvas().style.cursor = "pointer";
    if (!tagPinned || pin) { highlight(null); showPin(pi); }
    if (pin) focusPinCard(pi);
    return;
  }
  const f = pin ? featureAt(e.point) : hoveredAt(e.point);
  if (f === undefined) return; // (a hover lost a moment ago: kept, for now)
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
  openTags(f, e.lngLat, pin);
}

// A feature's popup, at a point, with its heights; pinned (clicked), it
// can also take the feature off its layer. Hovering, the mouse moving along
// the same feature only moves the popup: its heights stay.
let shown = null; // the feature the popup is for, and whether pinned
let shownAt = null; // { f, pin }: to show it again with later facts
function openTags(f, lngLat, pin) {
  tagPinned = pin;
  shownAt = { f, pin };
  const key = `${f.layer.id} ${f.properties["@type"]}/${f.properties["@id"]} ${pin}`;
  if (shown === key && tagPopup.isOpen()) return tagPopup.setLngLat(lngLat);
  shown = key;
  tagPopup.setLngLat(lngLat).setHTML(tagsHTML(f, pin)).addTo(map);
  const layer = layerOf(f);
  tagPopup.getElement()?.querySelector(".fi-exclude")?.addEventListener("click", () => setExcluded(layer, f.properties, true));
  showProfile(f, layer);
}

// A lift's bottom station is its lower end: its heights at both ends say
// which, and so whether it's a base lift. Then the panel and popups follow.
// Heights for plugins (js/map/plugins/): Mapterhorn's, credited once used.
async function heightAt(point, zoom) {
  sampler ||= createSampler(browserTileLoader());
  const h = await sampler.heightAt(point, zoom);
  if (!terrainUsed) { terrainUsed = true; setCredits(); }
  return h;
}

// A layer's later facts that came together, as one: each batch redraws its panel (France's
// train routes: three at once, a third of a second each).
const laterPending = new Map(); // layer -> Map(ref -> facts)
function laterFactsSoon(l, changes) {
  let by = laterPending.get(l);
  if (!by) {
    laterPending.set(l, (by = new Map()));
    pause().then(() => {
      laterPending.delete(l);
      laterFacts(l, [...by]);
    }).catch((err) => logEvent("error", `${l.id} facts: ${err.message}`));
  }
  for (const [ref, c] of changes) by.set(ref, { ...by.get(ref), ...c });
}

// A plugin's facts that came later, onto the layer's features as drawn now.
function laterFacts(l, changes) {
  const fc = state.data.get(l.id);
  if (!fc || !state.spec.layers.includes(l) || !applyLater(fc, changes)) return;
  standIns(fc.features, l);
  summaries.delete(fc);
  state.fields.set(l.id, fitFields(state.fields.get(l.id), fc.features, l.style.bins));
  // Drawn in them: draw again; else only the panels change.
  const field = l.style.colorBy && fieldByKey(l.style.colorBy, state.fields.get(l.id));
  if (field && changes.some(([, c]) => field.prop in c)) renderMap();
  else {
    setCredits(); // (whose facts they are: a timetable's feed)
    // (Named by them: an unnamed playground's park, js/map/plugins/within.)
    labelCache.delete(fc);
    if (l.style.labels) refreshLabels();
  }
  renderPanel();
  // Its popup, open, with them (a timetable's "loading…" no more).
  if (shownAt && tagPopup.isOpen() && layerOf(shownAt.f) === l) {
    shown = null;
    openTags(shownAt.f, tagPopup.getLngLat(), shownAt.pin);
  }
}

// ---------- heights (js/map/core/elevation.js) ----------
// A clicked line's popup gets its height profile: a lift's rise, a run's
// drop, else its climb and descent, and a chart. Tiles are fetched then.
let sampler = null;
const profiles = new Map(); // a line (its group, or its way) -> Promise<profile|null>

// The line to measure: the whole of a run in pieces (its relation, or its
// pieces joined end to end, the longer), or the way, all of it; the longest
// stretch if the pieces don't make one line. With `shapes` ({ ref: geometry }), the coarse
// ones' whole shapes in theirs (the layer's own left as they are).
function lineToMeasure(f, lid, shapes = null) {
  const fc = state.data.get(lid);
  const p = f.properties;
  const ref = (x) => `${x.properties["@type"]}/${x.properties["@id"]}`;
  const groups = (p._joined || "").trim().split(" ").filter(Boolean);
  const mine = groups.length === 1
    ? fc.features.filter((x) => (x.properties._joined || "").includes(` ${groups[0]} `))
    : fc.features.filter((x) => ref(x) === ref(f));
  const geometryOf = (x) => (shapes && x.properties["@coarse"] !== undefined && shapes[ref(x)]) || x.geometry;
  const partsOf = (fs) => fs.flatMap((x) => { const g = geometryOf(x); return g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []; });
  const len = (l) => l.reduce((m, q, i) => (i ? m + Math.hypot(q[0] - l[i - 1][0], (q[1] - l[i - 1][1]) / Math.cos((q[1] * Math.PI) / 180)) : m), 0);
  // (Each length once: a big river's pieces, each against the longest so far, took seconds a hover.)
  const longest = (fs) => mergeLines(partsOf(fs)).reduce((best, l) => { const n = len(l); return n > best.n ? { l, n } : best; }, { l: [], n: 0 });
  const rel = longest(mine.filter((x) => x.properties["@type"] === "relation"));
  const ways = longest(mine.filter((x) => x.properties["@type"] !== "relation"));
  return { key: groups.length === 1 ? `${lid} ${groups[0]}` : `${lid} ${ref(f)}`, line: rel.n >= ways.n ? rel.l : ways.l, coarse: coarseIn(mine) };
}

// A layer whose plugin gives it a slope (js/map/plugins/: lifts up, runs down):
// its profiles drawn that way, whichever way their pieces were joined. Else
// null: either way.
const goesUp = (layer) => { const s = slopeOf(layer); return s ? s === "up" : null; };
function orient(pr, layer) {
  const up = goesUp(layer);
  if (!pr || up === null || (pr.end > pr.start) === up) return pr;
  return { ...pr, d: pr.d.map((d) => pr.length - d).reverse(), h: [...pr.h].reverse(), start: pr.end, end: pr.start, climb: pr.descent, descent: pr.climb };
}
// A line's profile, measured once (its tiles fetched then), along its whole shape: a coarse
// outline (#905) can be a few hundred metres off it, up the side of its valley (#949).
// The whole shapes are read for it alone: put in the layer, it would be measured and drawn
// again, all of it, on every hover of a coarse line (#1197: most of a country's rivers).
function profileOf(f, lid, measured = lineToMeasure(f, lid)) {
  const { key, line, coarse } = measured;
  if (line.length < 2) return Promise.resolve(null);
  sampler ||= createSampler(browserTileLoader());
  const whole = async () => {
    if (!coarse.length) return line;
    return lineToMeasure(f, lid, await fullShapes(coarse)).line;
  };
  if (!profiles.has(key)) profiles.set(key, whole().then((l) => profile(l, sampler)).catch((err) => { logEvent("error", `heights: ${err.message}`); return null; }));
  return profiles.get(key);
}

async function showProfile(f, layer) {
  if (!layer || !/LineString/.test(f.geometry?.type || "")) return;
  const el = tagPopup.getElement()?.querySelector(".fi-tags");
  if (!el) return;
  const box = document.createElement("div");
  box.className = "fi-elev";
  box.textContent = "measuring heights…";
  el.before(box);
  const measured = lineToMeasure(f, layer.id);
  if (measured.line.length < 2) return box.remove();
  const p = f.properties;
  const pr = orient(await profileOf(f, layer.id, measured), layer);
  if (!box.isConnected) return;
  if (!pr) { box.textContent = "no heights for this one"; return; }
  const up = goesUp(layer);
  const m = (v) => `${Math.round(v).toLocaleString("en")} m`;
  // Top to bottom: pieces joined end to end may not run one way (a run's
  // two branches meeting), so not its first point to its last.
  const facts = up === true ? `rises ${m(pr.max - pr.min)}, ${m(pr.min)} to ${m(pr.max)}`
    : up === false ? `drops ${m(pr.max - pr.min)}, ${m(pr.max)} to ${m(pr.min)}`
    : `climbs ${m(pr.climb)}, descends ${m(pr.descent)}`;
  const color = (ownColoured(layer.style) && ownColor(p)) || layer.style.color;
  box.innerHTML = `<div class="fi-elev-facts" title="heights of the ground, from Mapterhorn's terrain tiles">${escapeHTML(facts)}</div>${profileSVG(pr, { color })}`;
  if (!terrainUsed) { terrainUsed = true; setCredits(); }
}
map.on("mousemove", (e) => showTags(e, false));
map.on("click", (e) => showTags(e, true));
map.on("mouseout", () => { clearTimeout(letGo); letGo = null; hoveredF = null; tagPinned || (tagPopup.remove(), highlight(null)); });
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && tagPopup.isOpen()) {
    tagPopup.remove();
    tagPinned = false;
    highlight(null);
  }
});

// ---------- pins ----------
// Places marked by hand (js/map/core/pins.js): numbered dots over everything, with
// their labels. Hover one for its note; click it to edit or delete it.
const PIN_LAYERS = ["walk:casing", "walk:line", "pins:dot", "pins:n", "pins:label"];
const NO_WALK = { type: "FeatureCollection", features: [] };
mapReady.then(() => {
  // The walk from a pin to a thing hovered in the layer's list (showWalk), under the pins.
  map.addSource("walk", { type: "geojson", data: NO_WALK });
  map.addLayer({ id: "walk:casing", type: "line", source: "walk", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#fff", "line-width": 7, "line-opacity": 0.9 } });
  map.addLayer({ id: "walk:line", type: "line", source: "walk", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": PIN_COLOR, "line-width": 3.5, "line-dasharray": [1, 1.6] } });
  map.addSource("pins", { type: "geojson", data: pinsGeoJSON(state.spec.pins) });
  map.addLayer({ id: "pins:dot", type: "circle", source: "pins", paint: { "circle-radius": 10, "circle-color": PIN_COLOR, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "pins:n", type: "symbol", source: "pins", layout: { "text-field": ["to-string", ["get", "n"]], "text-font": LABEL_FONT, "text-size": 11, "text-allow-overlap": true, "text-ignore-placement": true }, paint: { "text-color": "#fff" } });
  map.addLayer({ id: "pins:label", type: "symbol", source: "pins", layout: { "text-field": ["get", "label"], "text-font": LABEL_FONT, "text-size": 13, "text-anchor": "left", "text-offset": [1.1, 0], "text-max-width": 12 }, paint: { "text-color": PIN_COLOR, "text-halo-color": "#fff", "text-halo-width": 1.5 } });
});

function renderPins() {
  map.getSource("pins")?.setData(pinsGeoJSON(state.spec.pins));
  for (const id of PIN_LAYERS) if (map.getLayer(id)) map.moveLayer(id); // over layers added since
}

function pinIndexAt(point) {
  if (!map.getLayer("pins:dot")) return -1;
  const f = map.queryRenderedFeatures([[point.x - 2, point.y - 2], [point.x + 2, point.y + 2]], { layers: ["pins:dot", "pins:n", "pins:label"] })[0];
  return f ? f.properties.n - 1 : -1;
}

// A note's links, clickable.
const linkify = (s) => escapeHTML(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);

// Hovered on the map: its name and note (links clickable).
function showPin(i) {
  const p = state.spec.pins[i];
  tagPinned = false;
  shown = null;
  tagPopup.setLngLat([p.lng, p.lat])
    .setHTML(`<div class="pin-view"><div class="pin-head"><span class="pin-n">${i + 1}</span><strong>${escapeHTML(pinName(p, i))}</strong></div>${p.note ? `<div class="pin-note">${linkify(p.note)}</div>` : ""}<div class="muted">${isNarrow() ? "Tap" : "Click"} to edit</div></div>`)
    .addTo(map);
}

// Right of the map, one thing at a time (issue #318): the layer or the pins
// picked on the legend, or what's here, picked on the map; the last picked
// replaces what was there. On phones, the layer's panel goes under the legend in
// the sheet, and the pins and what's here in their own tabs (js/map/core/sheet.js).
function renderSide() {
  const pins = state.spec.pins || [];
  if (state.inspecting && !state.spec.layers.some((l) => l.id === state.inspecting)) state.inspecting = null;
  const layer = state.spec.layers.find((l) => l.id === state.inspecting);
  const here = !!state.here;
  const has = { layer: !!layer, pins: pins.length > 0, here };
  // What it showed gone: closed.
  if (state.sideTab && !has[state.sideTab]) state.sideTab = null;
  const side = $("#side");
  const open = !!state.sideTab;
  if (side.hidden !== !open) {
    side.hidden = !open;
    document.body.classList.toggle("has-side", open);
    map.resize();
  }
  $("#sidename").textContent = { layer: layer?.label, pins: "Pins", here: "What’s here" }[state.sideTab] || "";
  $("#sideedit").hidden = !layer || state.sideTab !== "layer";
  $("#herecard").hidden = !here || (!isNarrow() && state.sideTab !== "here");
  $("#sideedit").classList.toggle("on", !!layer && state.editing === layer.id);
  $("#layerinfo").hidden = !layer || (!isNarrow() && state.sideTab !== "layer");
  if ($("#layerinfo").hidden) { endListHover(); setListMatches(null, null); }
  $("#pincards").hidden = state.sideTab !== "pins" && !isNarrow();
  renderLayerInfo(layer);
  // Typing in a card: the change came from there, and rebuilding would lose the caret.
  if ($("#pincards").contains(document.activeElement)) return;
  $("#pincards").replaceChildren(...pins.map(pinCard));
}
/** Show `tab` ("layer", "pins" or "here") at the right, in place of what was there. */
function showSide(tab) {
  state.sideTab = tab;
  renderSide();
}
// (Phone or not decides where the panel's parts show.)
matchMedia("(max-width: 760px)").addEventListener("change", () => renderSide());
const inspect = (id) => { state.inspecting = id; if (id || state.sideTab === "layer") showSide("layer"); else renderSide(); };
// A layer the chat added, else one whose things it changed (its filters, what it is):
// its panel opened (the last, if several). Not for its look alone ("make parks red",
// "hide parks": its style), its name, a removal or the area.
function inspectChanged(before) {
  const what = ({ style, label, ...l }) => JSON.stringify(l);
  const old = new Map(before.layers.map((l) => [l.id, what(l)]));
  const changed = state.spec.layers.filter((l) => old.get(l.id) !== what(l));
  const added = changed.filter((l) => !old.has(l.id));
  const l = (added.length ? added : changed).at(-1);
  if (l) inspect(l.id);
}
// "show all ✕", by a filtered layer's count; "10 of 216 shown", where there's no count (heatmaps, dots).
const clearButton = (l) => el("button", { class: "lb-clear", title: `show them all again (now: ${filtersText(l)})`, onclick: () => clearFilters(l) }, "show all ✕");
function filteredLine(l) {
  const n = l.where?.length ? filteredCount(l) : null;
  return n ? el("div", { class: "lb-filtered" }, `${n.shown.toLocaleString("en")} of ${n.total.toLocaleString("en")} shown `, clearButton(l)) : null;
}

// ---------- a layer's panel (js/map/core/layerbar.js) ----------
// What's on the layer, in sum, and a row per thing: hover one to light it
// up on the map, click it to go there and open its popup.
// Narrowing it is filtering it (its filters, below): the map, the list and exports. The search box only finds in the list.
const listView = { sort: null, picked: false, filter: "", inView: false, layer: null };
const summaries = new WeakMap(); // the layer's data -> its summary
const heights = new Map(); // a thing (its layer and key) -> { rise (+) or drop (-), min, max } in m, once measured; null: none
let heightsFor = null; // the layer whose heights are being measured

// Layers with a slope (lifts, runs): how far each goes up or down, in the list.
const hasHeights = (l) => slopeOf(l) !== null;

function summaryOf(l) {
  const fc = state.data.get(l.id);
  if (!fc) return null;
  const k = `${l.style.colorBy} ${l.style.routeColors}`;
  const had = summaries.get(fc);
  if (had?.k === k) return had.s;
  applyStyleFields(fc, l.style, state.fields.get(l.id)); // (its things' colours)
  const s = layerSummary(fc, l.style, { catalog: state.catalog, fields: state.fields.get(l.id) || [] });
  summaries.set(fc, { k, s });
  return s;
}

// Fields a point layer may be drawn as a heatmap of (a field's `heat`, js/map/plugins/).
const heatables = (l) => (layerKind(state.data.get(l.id)) === "point" ? (state.fields.get(l.id) || []).filter((f) => f.heat) : []);

// A plugin's summary line; one with items (the sheet's rows not placed) opens
// to list them all.
function summaryLine(x) {
  // A help page entry (help.html#…) about it.
  const help = x.help ? [" · ", el("a", { class: "lb-help", href: `help.html#${x.help}`, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, "help")] : [];
  if (!x.items?.length) return el("div", { class: "lb-plugin", title: x.why || "" }, x.text, ...help);
  return el("details", { class: "lb-plugin" }, el("summary", { title: x.why || "" }, x.text, ...help),
    el("ul", { class: "lb-items" }, x.items.map((it) => el("li", { title: it.why || "" }, it.text))));
}

function renderLayerInfo(l) {
  const box = $("#layerinfo");
  if (!l) { box.replaceChildren(); listView.layer = null; setListMatches(null, null); return; }
  const s = summaryOf(l);
  if (listView.layer !== l.id) { Object.assign(listView, { layer: l.id, filter: "", sort: null, picked: false }); setListMatches(null, null); }
  // The colours' rows pick by the field it's coloured by, as its filter (when it can be filtered by).
  const colorField = filterFields(l).find((f) => f.key === l.style.colorBy && filterCard(f).kind === "classes");
  const colorPicks = (l.where || []).find((w) => w.field === colorField?.key && (w.op === "in" || w.op === "all"))?.value || [];
  const colorPick = (c) => (colorField ? el("button", {
    class: `lb-pick${colorPicks.includes(c.id) ? " on" : ""}`, title: colorPicks.includes(c.id) ? "unpick" : colorPicks.length ? "show these too" : "show only these",
    onclick: () => { const w2 = toggleValue(l.where || [], colorField.key, c.id); const now = w2.find((x) => x.field === colorField.key); setWhere(l, w2, now ? `filter ${describeFilter(now, colorField)}` : `unfilter ${colorField.label}`); },
  }, c.label) : c.label);
  // Typing in the search box: only the list changes.
  if (box.contains(document.activeElement) && document.activeElement.matches("input[type=search]") && box.dataset.layer === l.id) return renderLayerRows(l, s);
  box.dataset.layer = l.id;
  const noun = l.label;
  // In all: how long, or how big, as most of it is (parks, though a few are lines).
  const most = s && sizeSorts(s.items)[0]?.[0];
  const total = s ? [most === "length" && s.length && formatLength(s.length), most === "area" && s.area && formatArea(s.area)].filter(Boolean) : [];
  const head = el("div", { class: "lb-head" }, swatch(l), el("strong", {}, l.label), el("span", { class: "spacer" }),
    el("button", { class: "icon", title: "close", onclick: () => inspect(null) }, "✕"));
  if (!s) return box.replaceChildren(head, el("div", { class: "lb-sum muted" }, state.status.get(l.id) || "loading…"));
  // A heatmap (js/map/core/heat.js): what its colours mean and its plugins' totals; its points aren't worth listing.
  if (l.style.heat) {
    const [row] = legendSubRows(l.style, state.data.get(l.id), state.fields.get(l.id));
    return box.replaceChildren(head, el("div", { class: "lb-sum" },
      el("div", { class: "lb-stack", title: "smoothed over about 400 m, the same at every zoom" }, NUMBER_COLORS.map((c) => el("span", { style: `flex:1;background:${c}` }))),
      row ? el("div", { class: "muted" }, row.label) : null,
      ...summaryLines(l, state.data.get(l.id), state.fields.get(l.id) || []).map(summaryLine), filteredLine(l)), filterSection(l));
  }
  // Dots (js/map/core/dots.js): shares of a count, said by its plugin; the dots themselves aren't worth counting or listing.
  if (l.style.dots) {
    const shares = s.categories.length > 1 ? el("div", { class: "lb-stack", title: "the groups' shares" }, s.categories.map((c) => el("span", { style: `flex:${c.n};background:${c.color}`, title: c.label }))) : null;
    return box.replaceChildren(head, el("div", { class: "lb-sum" }, shares,
      ...summaryLines(l, state.data.get(l.id), state.fields.get(l.id) || []).map((x) => el("div", { class: "lb-plugin", title: x.why || "" }, x.text)), filteredLine(l)), filterSection(l));
  }
  // Filtered: how many of all (as on the legend), and one way to show them all again.
  const n = l.where?.length ? filteredCount(l) : null;
  const sum = el("div", { class: "lb-sum" },
    n ? el("div", { class: "lb-big" }, `${n.shown.toLocaleString("en")} of ${n.total.toLocaleString("en")} ${noun}`, total.length ? ` · ${total.join("")}` : "", clearButton(l))
      : el("div", { class: "lb-big" }, `${s.items.length.toLocaleString("en")} ${noun}`, total.length ? ` · ${total.join("")}` : ""),
    // What its plugins say about it as drawn (census: the area's totals).
    ...summaryLines(l, state.data.get(l.id), state.fields.get(l.id) || []).map(summaryLine),
    ...(s.totals || []).map((t) => el("div", { title: t.why }, t.text)),
    // (Those that can't be filtered by; the others are their filter's chips.)
    ...s.breakdowns.filter((b) => !filterFields(l).some((f) => f.key === b.key && filterCard(f).kind === "classes")).map((b) => el("div", { class: "lb-picks", title: b.why }, b.counts.map((c) => `${c.n.toLocaleString("en")} ${c.label}`).join(" · "))),
    s.unnamed ? el("div", { class: "muted" }, `and ${s.unnamed.toLocaleString("en")} without a name, not listed`) : null,
    leastNote(l) ? el("div", { class: "muted" }, leastNote(l)) : null);
  if (s.categories.length > 1 || (s.categories.length === 1 && s.categories[0].n < s.items.length)) {
    const sized = s.length > 0;
    const of = (c) => (sized ? c.length : c.n);
    sum.append(
      el("div", { class: "lb-stack", title: sized ? "by length" : "by number" }, s.categories.map((c) => el("span", { style: `flex:${of(c)};background:${c.color}`, title: c.label }))),
      el("div", { class: "lb-break" }, s.categories.flatMap((c) => [
        el("span", { class: "lb-dot", style: `background:${c.color}` }),
        el("span", {}, colorPick(c)),
        el("span", { class: "n" }, c.n.toLocaleString("en")),
        el("span", { class: "n" }, sized ? formatLength(c.length) : ""),
      ])));
  }
  const pop = popSorts(s.items);
  const sorts = [...sizeSorts(s.items), ["name", "name"], ...pop.sorts];
  if (pop.leads) sorts.unshift(...sorts.splice(sorts.findIndex(([v]) => v === "pop"), 1));
  if (hasHeights(l)) sorts.push(["height", goesUp(l) ? "biggest rise" : "biggest drop"]);
  const fields = state.fields.get(l.id) || [];
  for (const f of fields) if (f.sort && f.classes) sorts.push([`field:${f.key}`, f.sort]);
  if (s.categories.length > 1) sorts.push(["category", fieldByKey(l.style.colorBy, fields)?.label || "colour"]);
  // With pins: nearest first, by default (js/map/core/distance.js).
  const pins = state.spec.pins || [];
  if (pins.length) sorts.unshift(["pin", pins.length === 1 ? `closest to ${pinName(pins[0], 0)}` : "closest to a pin"]);
  // (The first, till one's picked: what's first can change as a layer loads, or with a pin.)
  if (!listView.picked || !sorts.some(([v]) => v === listView.sort)) listView.sort = sorts[0][0];
  const tools = el("div", { class: "lb-tools" },
    el("input", { type: "search", placeholder: "Search the list", title: "find in the list by name or what it says; the map keeps them all", value: listView.filter, "aria-label": `Search ${noun}`, oninput: (e) => { listView.filter = e.target.value; renderLayerRows(l, s); } }),
    el("label", { title: "only those you can see on the map now" }, el("input", { type: "checkbox", checked: listView.inView, onchange: (e) => { listView.inView = e.target.checked; renderLayerRows(l, s); } }), " in view"),
    el("label", {}, "sort ", el("select", { onchange: (e) => { Object.assign(listView, { sort: e.target.value, picked: true }); renderLayerRows(l, s); } },
      sorts.map(([v, t]) => el("option", { value: v, selected: listView.sort === v }, t)))));
  endListHover();
  box.replaceChildren(head, sum, filterSection(l), tools, el("ol", { class: "lb-list", onmouseleave: endListHover }));
  renderLayerRows(l, s);
  if (hasHeights(l)) measureHeights(l, s);
}

const riseKey = (l, it) => `${l.id} ${it.key}`;
const MAX_ROWS = 500;
function renderLayerRows(l, s) {
  const list = $("#layerinfo .lb-list");
  if (!list) return;
  const q = listView.filter.trim().toLowerCase();
  const b = map.getBounds();
  const view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  const matched = s.items.filter((it) => !q || it.name.toLowerCase().includes(q) || it.facts.some((f) => f.toLowerCase().includes(q)));
  // Searched: those found stand out on the map, the rest faded ("in view" isn't a search of what, only where).
  setListMatches(l, q ? matched : null);
  const shown = listView.inView ? matched.filter((it) => inBox(it, view)) : matched;
  const up = goesUp(l) === true;
  const heightOf = (it) => { const h = heights.get(riseKey(l, it)); return h ? Math.abs(h.rise) : null; };
  const lowOf = (it) => heights.get(riseKey(l, it))?.min ?? null;
  // Sorted by the pins: metres to the nearest, each thing worked out once for these pins.
  const pins = state.spec.pins || [];
  const byPin = listView.sort === "pin" && pins.length > 0;
  // On foot, once each pin's walks are worked out (as the crow flies till then).
  const walks = byPin ? pins.map((p) => walkFrom(l, p)) : [];
  const pinsKey = JSON.stringify([pins.map((p) => [p.lng, p.lat]), walks.map((w) => (w ? 1 : 0))]);
  const near = (it) => { if (it._pinsKey !== pinsKey) Object.assign(it, { _pinsKey: pinsKey, _near: nearestWalk(it.features, pins, walks, walkTo) }); return it._near; };
  const nearOf = (it) => near(it)?.metres ?? null;
  const sorted = sortItems(shown, listView.sort, { heightOf, lowOf, nearOf, categories: s.categories, fields: state.fields.get(l.id) || [] });
  const barLayer = (state.fields.get(l.id) || []).some((f) => f.bar);
  const rows = sorted.slice(0, MAX_ROWS).map((it) => {
    const n = byPin ? near(it) : null;
    // As the crow flies; with several pins, which it's closest to.
    const size = n ? (n.metres === 0 ? "at the pin" : `${n.how === "walk" ? "" : "~"}${formatLength(n.metres)}`) : it.noSize ? "" : it.length ? formatLength(it.length) : it.area ? formatArea(it.area) : "";
    const facts = n && pins.length > 1 ? [`closest to ${pinName(pins[n.pin], n.pin)}`, ...it.facts].slice(0, 2) : it.facts;
    // No dot where it would only say the layer's colour and a bar says more (a ski area's runs).
    const dot = !(barLayer && !it.category);
    return el("li", { "data-key": it.key, class: dot ? "" : "nodot", onmouseenter: () => hoverItem(l, it), onmouseleave: endListHover, onclick: () => goToItem(l, it) },
      dot ? el("span", { class: "lb-dot", style: `background:${it.color || l.style.color}` }) : null,
      el("span", { class: "nm" }, ...it.badges.map((b) => el("span", { class: "lb-base", title: b.why }, b.label)), it.standIn ? el("i", { title: "no name of its own in OpenStreetMap: named after what it's in" }, it.name) : it.name, facts.length ? el("span", { class: "facts" }, facts.join(" · ")) : null, it.bar ? barEl(it.bar) : null),
      el("span", { class: `v${n && n.how !== "walk" ? " muted" : ""}`, title: n ? WALK_WHY[n.how] : "" }, size),
      hasHeights(l) ? el("span", { class: "v h" }, ...riseText(l, it)) : null);
  });
  if (sorted.length > MAX_ROWS) rows.push(el("li", { class: "more muted" }, `and ${(sorted.length - MAX_ROWS).toLocaleString("en")} more: filter to find them`));
  if (!sorted.length) rows.push(el("li", { class: "more muted" }, q ? "none match" : listView.inView ? "none in view" : "nothing named"));
  endListHover();
  list.replaceChildren(...rows);
}

// Walking distances from the pins (js/map/core/routing.js): the paths and
// streets within WALK_MAX of a pin, searched outward from it once; the
// layer's list is drawn again when it's done. By pin position.
const WALK_MAX = 10000; // metres walked
const WALK_WHY = {
  walk: "walking, along paths and streets in OpenStreetMap, to its nearest part",
  crow: `as the crow flies: no walk found within ${WALK_MAX / 1000} km along OpenStreetMap's paths and streets`,
  pending: "as the crow flies, while the walk is worked out",
};
const walkCache = new Map(); // "lng,lat" -> { graph, run } or { failed }; a promise while worked out
function walkFrom(l, pin) {
  const k = `${pin.lng},${pin.lat}`;
  const w = walkCache.get(k);
  if (w && !(w instanceof Promise)) return w;
  if (!w) {
    // Kept for these pins only.
    const keep = new Set((state.spec.pins || []).map((p) => `${p.lng},${p.lat}`));
    for (const key of walkCache.keys()) if (!keep.has(key)) walkCache.delete(key);
    const dy = (WALK_MAX + 300) / 111195, dx = dy / Math.cos((pin.lat * Math.PI) / 180);
    // The basemap's tiles' paths and streets (js/map/core/ofmways.js), not the GOB's: issue #117.
    const p = ofmWalkways([pin.lng - dx, pin.lat - dy, pin.lng + dx, pin.lat + dy])
      .then(({ features }) => { const graph = buildGraph(features, OFM_GRAPH); return { graph, run: distancesFrom(graph, [pin.lng, pin.lat], { max: WALK_MAX }) }; })
      .catch((err) => { logEvent("error", `walking distances: ${err.message}`); return { failed: true }; })
      .then((done) => {
        if (walkCache.get(k) !== p) return;
        walkCache.set(k, done);
        const shown = state.spec.layers.find((x) => x.id === state.inspecting);
        if (shown && summaryOf(shown) && listView.sort === "pin") renderLayerRows(shown, summaryOf(shown));
      });
    walkCache.set(k, p);
  }
  return null;
}

// Huge areas drawn from their coarse outlines (#905, js/map/core/coarse.js): their whole shapes
// for those in `box` (none: all) coarser than `pixel` metres, the layers measured again
// and drawn.
const shapesIn = (box, pixel = 0) => wholeShapes([...new Set(state.spec.layers.flatMap((l) => coarseIn(state.data.get(l.id)?.features, box, pixel)))]);
// The whole shapes of these ("type/id"), in every layer that has them.
async function wholeShapes(refs) {
  if (!refs.length) return;
  const shapes = await fullShapes(refs);
  for (const l of state.spec.layers) {
    const fc = state.data.get(l.id);
    const coarse = (fc?.features || []).filter((f) => f.properties?.["@coarse"] !== undefined);
    if (!coarse.length || !withShapes(fc, shapes)) continue;
    // (Areas: only those measured again. Lines not at all: a coarse line's length is its
    // whole one's already, "@length", so its pieces' sums don't change.)
    const now = new Set(coarse.filter((f) => f.properties["@coarse"] === undefined && !/Line/.test(f.geometry?.type)).map((f) => featureRef(f.properties)));
    if (now.size) measure({ features: fc.features.filter((f) => now.has(featureRef(f.properties))) });
    // (Routes side by side: their pieces are of the shapes there were, #1220.)
    if (drawnBundled.has(l.id)) await resendRoutes(l.id, fc);
    else if (!details.has(l.id)) sendLayer(l.id, fc); // (a big one's: detailView's, those in view)
    // (What's highlighted: a copy, of the shapes there were too.)
    if (hoverShown.has(l.id)) drawHighlight(...lastHighlight);
  }
}
const finer = createLoading($("#finer"));
// Those in view, once their outlines are coarser than a pixel there.
let shaping = false, shapeAgain = false;
const shapesView = () => { if (shaping) shapeAgain = true; else finer.during(readShapes()); };
async function readShapes() {
  const b = map.getBounds();
  shaping = true;
  try {
    await shapesIn([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], metresPerPixel(map.getZoom(), map.getCenter().lat));
  } catch (err) {
    console.warn("huge shapes:", err);
  } finally {
    shaping = false;
    detailView(); // (after: a layer just sent with its whole shapes had its detail then)
    if (shapeAgain) {
      shapeAgain = false;
      shapesView();
    }
  }
}
map.on("moveend", routesView);
map.on("moveend", shapesView);

// A layer too big to load whole has only its bigger areas (#1242): the small ones in view too,
// once the view is small enough to read them all. Those of the last view alone, so that
// moving about doesn't pile them up; none again zoomed out, where some would look like all.
let smalling = false, smallAgain = false;
const smallView = () => { if (smalling) smallAgain = true; else if (state.least.size) finer.during(readSmall()); };
async function readSmall() {
  smalling = true;
  try {
    const b = map.getBounds(), view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    for (const l of [...state.spec.layers]) {
      const had = state.least.get(l.id);
      if (!had || !state.data.has(l.id)) continue;
      const inside = had.box && had.box[0] <= view[0] && had.box[1] <= view[1] && had.box[2] >= view[2] && had.box[3] >= view[3];
      // (A bit past the view, so a small move needs no more. Zoomed in within the last: as it is.)
      const px = (view[2] - view[0]) / 4, py = (view[3] - view[1]) / 4;
      const box = [view[0] - px, view[1] - py, view[2] + px, view[3] + py];
      if (inside) continue;
      const fits = await smallFit(box, l);
      if (!fits && !had.box) continue;
      const area = areaGeometry();
      const { geojson: more, later = [] } = fits ? await fetchLayer(l, box, { heightAt, cut: Promise.resolve(area) }) : {};
      // (The layer gone, or read again, meanwhile.)
      if (state.least.get(l.id) !== had || !state.data.has(l.id)) continue;
      const kept = more ? (area ? await inSlices(clipSteps(more, area)) : more).features : [];
      if (state.least.get(l.id) !== had || !state.data.has(l.id)) continue;
      const seen = new Set(had.big.features.map((f) => featureRef(f.properties)));
      state.data.set(l.id, { ...had.big, features: [...had.big.features, ...kept.filter((f) => !seen.has(featureRef(f.properties)))] });
      state.least.set(l.id, { ...had, box: fits ? box : null });
      refilter(l);
      thinLayer(l.id, state.data.get(l.id));
      renderMap();
      renderPanel();
      // (The names of the unnamed in view, big ones too.)
      for (const f of later) f.then((changes) => laterFactsSoon(l, changes)).catch((err) => logEvent("error", `${l.id} facts: ${err.message}`));
    }
  } catch (err) {
    logEvent("error", `small areas: ${err.message}`);
  } finally {
    smalling = false;
    if (smallAgain) {
      smallAgain = false;
      smallView();
    }
  }
}
map.on("moveend", smallView);
// What a layer without its small areas says of them.
function leastNote(l) {
  const at = state.data.has(l.id) && state.least.get(l.id);
  if (!at) return null;
  const ha = at.least / 1e4;
  return at.box ? `${ha} ha or more, and the smaller ones in view` : `${ha} ha or more: zoom in for smaller ones`;
}
map.on("moveend", () => sendStreets());

// "In view": the list follows the map.
map.on("moveend", () => {
  const l = listView.inView && state.spec.layers.find((x) => x.id === state.inspecting);
  if (l && summaryOf(l)) renderLayerRows(l, summaryOf(l));
});

// "↓ 459 m"; a lift's also its base, where it starts: "↑ 526 m", "from 1,541 m".
function riseText(l, it) {
  const h = heights.get(riseKey(l, it));
  if (h === undefined) return ["…"];
  if (h === null) return [];
  const m = (v) => `${Math.abs(Math.round(v)).toLocaleString("en")} m`;
  return [`${h.rise >= 0 ? "↑" : "↓"} ${m(h.rise)}`, h.rise >= 0 ? el("span", { class: "base", title: "the height of its bottom station" }, `from ${m(h.min)}`) : null].filter(Boolean);
}

// Each thing's rise or drop, one at a time (they share tiles), shown as measured.
async function measureHeights(l, s) {
  if (heightsFor === l.id) return;
  heightsFor = l.id;
  for (const it of s.items) {
    if (state.inspecting !== l.id) break;
    const k = riseKey(l, it);
    if (heights.has(k)) continue;
    if (!/LineString/.test(it.rep.geometry?.type || "")) { heights.set(k, null); continue; }
    const pr = await profileOf(it.rep, l.id);
    // Top to bottom (see showProfile).
    heights.set(k, pr ? { rise: (goesUp(l) ? 1 : -1) * (pr.max - pr.min), min: pr.min, max: pr.max } : null);
    if (pr && !terrainUsed) { terrainUsed = true; setCredits(); }
    const cell = $(`#layerinfo .lb-list li[data-key="${CSS.escape(it.key)}"] .h`);
    if (cell) cell.replaceChildren(...riseText(l, it));
  }
  if (heightsFor === l.id) heightsFor = null;
  if (state.inspecting === l.id && (listView.sort === "height" || listView.sort.startsWith("field:"))) renderLayerRows(l, s);
}

// The map feature a thing's row stands for: its own, on the layer's map layer for its shape.
function itemFeature(l, it) {
  const f = it.rep;
  const kind = /Line/.test(f.geometry.type) ? "line" : /Polygon/.test(f.geometry.type) ? "fill" : "pt";
  return { ...f, layer: { id: `u:${l.id}:${kind}` } };
}

// A name hovered in the layer's list highlights its feature for as long as
// the mouse is on it, popup or not; leaving the name, or the list being
// drawn afresh under the mouse (it follows the map), ends it.
function hoverItem(l, it) {
  listHover = true;
  // An area and the points of its name in it (js/map/core/layerbar.js): all of them.
  hoverSet = it.points ? refsSet(l, it.features, "hover") : null;
  highlight(hoverSet ? null : itemFeature(l, it));
  // Sorted by the pins: the walk there, from the nearest (js/map/core/distance.js).
  showWalk(listView.sort === "pin" ? walkLine(state.spec.pins || [], it._near) : null);
}
function endListHover() {
  if (!listHover) return;
  listHover = false;
  hoverSet = null;
  highlight(null);
  showWalk(null);
}
// The walk from a pin, as a dashed line on the map ([lng, lat] points), or none.
let walkShown = true; // (unknown at first: cleared the first time)
function showWalk(line) {
  if (!line && !walkShown) return; // (none, already: not sent again on every hover)
  walkShown = !!line;
  map.getSource("walk")?.setData(line ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line } } : NO_WALK);
}

function goToItem(l, it) {
  const b = bboxOf(it.features.filter((f) => !f.properties._outside).length ? it.features.filter((f) => !f.properties._outside) : it.features);
  if (!b) return;
  if (b[0] === b[2] && b[1] === b[3]) map.easeTo({ center: [b[0], b[1]], zoom: Math.max(map.getZoom(), 16), offset: [0, -sheetCover() / 2] });
  else map.fitBounds(b, { padding: fitPadding(), maxZoom: 17 });
  const f = itemFeature(l, it);
  highlight(null);
  highlight(f);
  openTags(f, pointOn(f), true);
  for (const li of document.querySelectorAll("#layerinfo .lb-list li.on")) li.classList.remove("on");
  document.querySelector(`#layerinfo .lb-list li[data-key="${CSS.escape(it.key)}"]`)?.classList.add("on");
}

function pinCard(p, i) {
  const links = el("div", { class: "pin-links" });
  const showLinks = () => links.replaceChildren(...(p.note.match(/https?:\/\/[^\s]+/g) || []).map((u) => el("a", { href: u, target: "_blank", rel: "noopener" }, u.replace(/^https?:\/\/(www\.)?/, ""))));
  const grow = (t) => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
  const changed = () => { saver.schedule(); renderPins(); };
  const note = el("textarea", {
    class: "pin-note", rows: 2, placeholder: "Notes", "aria-label": `Notes for pin ${i + 1}`,
    oninput: (e) => { p.note = e.target.value; grow(e.target); showLinks(); changed(); },
  }, p.note || "");
  showLinks();
  requestAnimationFrame(() => grow(note));
  return el("li", { class: "pincard", "data-i": i },
    el("div", { class: "pin-head" },
      el("button", { class: "pin-n", title: "Show on the map", onclick: () => { map.easeTo({ center: [p.lng, p.lat], offset: [0, -sheetCover() / 2] }); showPin(i); } }, String(i + 1)),
      el("input", { class: "pin-label", value: p.label, placeholder: `Pin ${i + 1}`, "aria-label": `Name of pin ${i + 1}`, oninput: (e) => { p.label = e.target.value; changed(); } }),
      el("button", { class: "icon", title: "Delete this pin (undo-able)", onclick: () => deletePin(i) }, "✕")),
    note,
    links);
}

// A pin clicked on the map: its card, ready for a note.
function focusPinCard(i) {
  if (state.sideTab !== "pins") showSide("pins");
  const card = $(`#pincards li[data-i="${i}"]`);
  if (!card) return;
  showPane("pins");
  card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  card.classList.remove("flash");
  void card.offsetWidth; // restart the animation
  card.classList.add("flash");
  if (!isNarrow()) card.querySelector(".pin-note").focus(); // on a phone that would open the keyboard
}

// Pin a place (from the chat or the right-click popup): undo-able.
async function addPin(pin, text) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  const ch = applyActions(state.catalog, state.spec, { area: [], actions: [{ op: "pin", pin }] }, "");
  if (JSON.stringify(before) !== JSON.stringify(state.spec)) state.history = [...state.history.slice(-29), { spec: before, text }];
  say("sys", ch.notes.map((n) => `• ${n}`).join("\n"));
  // A new pin: the pins at the right, in place of what was there (where the
  // cursor is stays: pinned from the chat, it's still in the chat).
  if ((state.spec.pins?.length || 0) > (before.pins?.length || 0)) state.sideTab = "pins";
  renderPanel();
  renderPins();
  setBusy(false);
}

function deletePin(i) {
  const before = structuredClone(state.spec);
  const [p] = state.spec.pins.splice(i, 1);
  state.history = [...state.history.slice(-29), { spec: before, text: `delete pin ${i + 1}` }];
  logEvent("app", `deleted pin ${i + 1}: ${p.label}`);
  document.activeElement?.blur(); // so the pins panel is rebuilt
  tagPopup.remove();
  tagPinned = false;
  renderPanel();
  renderPins();
}

// Only the newest buttons in the chat work: when new ones come (one box,
// or several from one message), the older ones stop working.
function postChoices(boxes, { at } = {}) {
  for (const b of $("#log").querySelectorAll(".choicebox:not(.retired)")) {
    // (A big place's parts, or a downtown, not chosen yet: still open. Not
    // answering it isn't "all of it".)
    if (partsOffer?.box === b && cardOn("choices") === "stay") continue;
    b.classList.add("retired");
    b.querySelectorAll("button, input").forEach((x) => (x.disabled = true));
    if (state.offered?.box === b) state.offered = null;
  }
  if (at) at.replaceWith(...boxes);
  else $("#log").append(...boxes);
  $("#log").scrollTop = $("#log").scrollHeight;
}

// Buttons for the places an address or name could be ("35 Main St" in two
// towns, "pin walmart").
function offerPins(choices, text) {
  const box = el("div", { class: "msg sys choicebox" }, el("div", { class: "choices" },
    choices.map(({ offer, ...pin }) => el("button", { onclick: () => { box.querySelectorAll("button").forEach((b) => (b.disabled = true)); addPin(pin, `${text} → ${offer || pin.label}`); } }, offer || pin.label))));
  postChoices([box]);
}

// Colour a layer by a field, picked from buttons: undo-able.
function restyleTo(l, key, what) {
  const before = structuredClone(state.spec);
  l.style.colorBy = key;
  l.style.routeColors = false;
  state.history = [...state.history.slice(-29), { spec: before, text: what }];
  logEvent("app", `${l.id}: colour by ${key}`);
  renderMap();
  renderPanel();
}

// Buttons for the fields a filter's words could mean ("price under 1.1M":
// which price?): one sets that layer's filters.
function offerFilters(choices, text) {
  const box = el("div", { class: "msg sys choicebox" }, el("div", { class: "choices" },
    choices.map((c) => el("button", { title: c.what, onclick: () => {
      box.querySelectorAll("button").forEach((b) => (b.disabled = true));
      const l = state.spec.layers.find((x) => x.id === c.layer);
      if (!l) return;
      say("sys", `• ${l.id}: ${c.what}`);
      if (c.colorBy) return restyleTo(l, c.colorBy, `${text} → ${c.label}`);
      setWhere(l, c.where, `${text} → ${c.label}`);
    } }, c.label))));
  postChoices([box]);
}

// Addresses as you type one ("pin 35 De…"): every place with that house
// number in the area is read once (a query per number and area), then the
// street typed so far picks among them. Enter pins the first (or the one
// the arrows chose, highlighted), as does a click.
// Places as you type the area ("parks in wat…", "zoom to tor…", "add
// wat…", issue #82), from the place index: Enter or a click puts the one
// highlighted in the message and sends it; Tab puts it in without sending
// ("…and kitch…" next). After "add", layers are suggested too ("add par…":
// Parks), so a list of places doesn't hide them: first when the words read
// as a layer as spelt ("add parks", not "add paris"), else right after the
// first place. Places to add to an area are those near it (within
// NEARBY_KM of its box); with no area yet, the best known anywhere. The place picked is the one the message means
// (js/map/core/interpret.js `picked`).
// The name index, if one is given (?names=, js/map/core/data.js NAMES_URL): pins by name
// and address from it, not from the area's tiles (#334).
const names = NAMES_URL ? nameSearch(NAMES_URL) : null;
// The name index read ahead for the area (its pages), so a pin's suggestions wait for one read at most.
function prepareNames() {
  const boxes = state.spec.places.filter((p) => p.bbox).map((p) => p.bbox);
  if (!names || !boxes.length) return;
  const b = state.spec.bbox || unionBox(boxes);
  names.prepare({ bbox: b, near: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] }).catch(() => {});
}
const namesRead = async (what) => {
  const t = await names.traffic().catch(() => null);
  if (t) logEvent("app", `${what} · name index: ${(t.bytes / 1e3).toFixed(1)} kB in ${t.requests} requests this session`);
};

function setupPinSuggest() {
  const input = $("#input");
  const list = $("#pinsugg");
  const found = new Map(); // "number|box" (or "names|box") -> Promise of features
  let shown = [];
  let sel = -1;
  let timer;
  let slot = null; // the place being typed, while places are shown
  let picked = []; // places picked for the message being typed
  const hide = () => { list.hidden = true; shown = []; sel = -1; slot = null; preview(null); };
  // The pin highlighted (by the arrows, or the mouse over it) marked on the map.
  let previewing = false;
  const preview = (c) => {
    if (c && typeof c.lng === "number") (previewing = true), setPick({ geometry: { type: "Point", coordinates: [c.lng, c.lat] } });
    else if (previewing) (previewing = false), setPick(null);
  };
  // The streets near suggestions with no address ("lng,lat" -> "near …"), looked up as they're shown.
  const streets = new Map();
  // The area's box (its places', before they're looked up), else the view.
  const box = () => state.spec.bbox || (state.spec.places.some((p) => p.bbox) ? unionBox(state.spec.places.filter((p) => p.bbox).map((p) => p.bbox)) : viewBbox());
  const show = (items) => {
    shown = items;
    // The first is chosen until the arrows choose another: Enter pins it.
    sel = items.length ? Math.max(0, Math.min(sel, items.length - 1)) : -1;
    // Pins: the name, and under it what tells the place apart (its address);
    // or places and layers ({ place } or { layer }), while a place is typed.
    const lines = slot ? [] : suggestionLines(items, streets);
    const pinRow = ({ name, detail }) => ["📍 ", el("span", { class: "what" }, name, detail ? el("span", { class: "detail" }, detail) : "")];
    const row = (c, i) => (!slot ? pinRow(lines[i]) : c.layer ? ["＋ ", c.layer.name, el("span", { class: "muted" }, " · layer")] : ["⌖ ", describePlace(c.place)]);
    const hint = slot ? "Enter sends it; Tab puts it in the message" : "Enter pins it";
    list.replaceChildren(...items.map((c, i) => el("li", { class: i === sel ? "sel" : "", "aria-selected": String(i === sel), onmousedown: (e) => { e.preventDefault(); slot ? choose(c, true) : pick(c); },
      ...(slot ? {} : { onmouseenter: () => preview(c), onmouseleave: () => preview(shown[sel]) }) },
      ...row(c, i), el("kbd", { title: hint }, "↵"))));
    list.hidden = !items.length;
    preview(slot ? null : items[sel]);
    // Streets for those with no address: shown when found, if the list is still these.
    // (Not with the name index: it has them, or there's none to say.)
    const todo = names ? [] : items.filter((c, i) => lines[i]?.street && !streets.has(`${c.lng},${c.lat}`));
    for (const c of todo) streets.set(`${c.lng},${c.lat}`, ""); // (being looked up)
    // (In a mall, the mall: "in Fairview Park", issue #156.)
    const whereIs = async (pt) => { const mall = await mallAt(pt).catch(() => null); return mall ? `in ${mall}` : streetsNear(pt); };
    if (todo.length) Promise.all(todo.map(async (c) => streets.set(`${c.lng},${c.lat}`, await whereIs([c.lng, c.lat]).catch((err) => (logEvent("error", `streets near a suggestion: ${err.message}`), ""))))).then(() => shown === items && show(items));
  };
  const choose = (c, send) => (c.layer ? putLayer(c.layer, send) : putPlace(c.place, send));
  // The place picked, in the message in place of what was typed; sent, or not yet.
  const putPlace = (p, send) => {
    const at = slot;
    if (!at) return;
    input.value = input.value.slice(0, at.start) + p.name + (send ? "" : " ");
    picked = [...picked.filter((x) => x.osm !== p.osm), p];
    hide();
    if (send) onSend();
    else input.focus();
  };
  // A layer picked after "add": added as it is (as a "did you mean" button
  // does); or its name put in the message, to go on ("add parks in tor…").
  const putLayer = (c, send) => {
    const at = slot;
    if (!at) return;
    const name = c.name.toLowerCase();
    hide();
    if (!send) return (input.value = input.value.slice(0, at.start) + name + " "), input.focus();
    input.value = "";
    say("user", `add ${name}`);
    addConcept([c], `add ${name}`);
  };
  const pick = (c) => {
    input.value = "";
    hide();
    const { offer, area, also, ...pin } = c;
    say("user", `pin ${c.label}`);
    addPin(pin, `pin ${c.label}`);
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const want = addressPrefix(input.value);
    // "pin huro…": places by name.
    const name = !want ? pinNameIn(input.value) : null;
    if (!names && /^\s*pin\s/i.test(input.value)) namesFor(box()); // start looking: it takes a few seconds
    // (From two letters with the name index, "pin td": it read them ahead. Without, three.)
    if (name && !/^\d/.test(name) && name.trim().length >= (names ? 2 : 3)) return suggestNames();
    // Short of three letters: the index read ahead, so the first suggestions wait for one read.
    if (names && input.value.trim().length <= 3) prepareNames();
    if (names && /^\s*pin\s/i.test(input.value)) names.warm(name || "", { bbox: box(), near: map.getCenter().toArray() }).catch(() => {});
    if (names && want && !want.street) names.warmAddress(want.number, { bbox: box(), near: map.getCenter().toArray() }).catch(() => {});
    if (!input.value.trim()) picked = [];
    if (!want && !/^\s*pin\s/i.test(input.value)) return suggestPlaces();
    if (!want?.street) return hide();
    timer = setTimeout(async () => {
      const b = box();
      // (With the name index, read by the street's start: what's typed after it reads no more.)
      const key = `${want.number}|${b.join()}${names ? `|${streetStart(want.street)}` : ""}`;
      if (names && !found.has(key)) {
        const area = areaGeometry();
        found.set(key, names.addresses(want.number, want.street, { bbox: b, area, typing: true }).then((fs) => fs || []).catch((err) => { found.delete(key); logEvent("error", `address suggestions: ${err.message}`); return []; }));
        found.get(key).then(() => namesRead(`address suggestions for ${want.number} ${streetStart(want.street)}…`));
      }
      if (!found.has(key)) {
        list.replaceChildren(el("li", { class: "muted" }, `Looking up number ${want.number} in the area…`));
        list.hidden = false;
        const area = areaGeometry();
        const shown = lookupProgress(`Looking up number ${want.number} in the area`);
        found.set(key, findAddress(want.number, b, { area, onProgress: shown.onProgress }).catch((err) => { found.delete(key); logEvent("error", `address suggestions: ${err.message}`); return []; }).finally(shown.done));
      }
      // With the name index, places whose name starts with the number too ("pin 25 york":
      // 25 York (PATH)), after the addresses.
      const said = pinTextIn(input.value);
      const namedP = names && said ? names.like(said.replace(/^the\s+/i, ""), { bbox: b, area: areaGeometry(), near: map.getCenter().toArray() }).catch((err) => { logEvent("error", `name suggestions: ${err.message}`); return []; }) : null;
      const fs = await found.get(key);
      const named = namedP ? await namedP : [];
      const now = addressPrefix(input.value);
      if (!now?.street) return hide(); // sent, or cleared, meanwhile
      if (now.number !== want.number || pinTextIn(input.value) !== said) return; // typed on meanwhile
      const at = addressMatches(fs, { ...now, prefix: true });
      const also = named.length ? nameSuggestions(named, said, 8, { near: map.getCenter().toArray() }).filter((c) => !at.some((a) => a.label === c.label)) : [];
      if (also.length) knowWhere(also, named);
      // (Two kept for them, the rest addresses: a street's numbers can fill the list.)
      show([...at.slice(0, 8 - Math.min(2, also.length)), ...also].slice(0, 8));
    }, names ? 30 : 200);
  });
  // Named places in the area, looked up once per area; matched as you type.
  const namesFor = (b) => {
    const key = `names|${b.join()}`;
    if (!found.has(key)) {
      const area = areaGeometry();
      const shown = lookupProgress("Looking up places to pin");
      const p = namedFeatures(b, { area, onProgress: shown.onProgress }).catch((err) => { found.delete(key); logEvent("error", `name suggestions: ${err.message}`); return []; }).finally(shown.done);
      p.then(() => (p.done = true));
      found.set(key, p);
    }
    return found.get(key);
  };
  // The last suggestions from the name index, while the next are looked up: those still
  // matching what's typed, shown at once, and a line saying more are coming.
  let lastNamed = null;
  const suggestNames = () => {
    timer = setTimeout(async () => {
      const typed = addressPrefix(input.value) ? null : pinNameIn(input.value);
      if (!typed || /^\d/.test(typed)) return hide(); // sent or cleared meanwhile
      // (As typed, "the" and all, to rank by: "pin the great ca", The Great Canadian Sox Shop first.)
      const said = () => pinTextIn(input.value) || typed;
      let searching = null;
      if (names) {
        searching = setTimeout(() => {
          show(lastNamed && typed.toLowerCase().startsWith(lastNamed.typed.toLowerCase()) ? nameSuggestions(lastNamed.named, said(), 8, { near: map.getCenter().toArray() }) : []);
          list.append(el("li", { class: "muted" }, "Searching…"));
          list.hidden = false;
        }, 150);
      }
      // Two streets ("pin king and un", #350): where they meet, nearest first, then places so
      // named ("King and Union Café"), two kept for them. The second short of two letters
      // ("pin king and"): the places first, the crossings after.
      const cross = names && crossingIn(typed);
      if (cross) {
        const near = map.getCenter().toArray();
        const [at, named] = await Promise.all([
          names.crossings(cross.a, cross.b, { bbox: box(), area: areaGeometry() }).catch((err) => { logEvent("error", `crossing suggestions: ${err.message}`); return []; }),
          names.like(typed, { bbox: box(), area: areaGeometry(), near }).catch((err) => { logEvent("error", `name suggestions: ${err.message}`); return []; }),
        ]);
        clearTimeout(searching);
        namesRead(`suggestions for “${typed}”: ${at.length} crossings, ${named.length} places`);
        const now = addressPrefix(input.value) ? null : pinNameIn(input.value);
        if (!now) return hide(); // sent or cleared meanwhile
        if (now !== typed) return; // typed on meanwhile: that has its own lookup
        if (at.length) {
          const places = nameSuggestions(named, said(), 8, { near });
          knowWhere(places, named);
          if (cross.b.replace(/\W/g, "").length < 2) return show([...places, ...crossingPins(at, near, 8)].slice(0, 8));
          return show([...crossingPins(at, near, 8 - Math.min(2, places.length)), ...places].slice(0, 8));
        }
      }
      // From the name index, what's typed so far; else every named place in the area, once.
      const fs = names
        ? names.like(typed, { bbox: box(), area: areaGeometry(), near: map.getCenter().toArray() }).catch((err) => { logEvent("error", `name suggestions: ${err.message}`); return []; })
        : namesFor(box());
      if (!names && !fs.done) {
        list.replaceChildren(el("li", { class: "muted" }, "Looking up places in the area…"));
        list.hidden = false;
      }
      // Neighbourhoods too, from the place index (issue #131): those OSM maps only as a boundary.
      // With the name index, its places are shown when it answers, the neighbourhoods
      // added when they come: suggestions wait on nothing else.
      const areasP = searchPlaces(typed, { near: map.getCenter().toArray(), within: { bbox: box(), km: 0.01 } }).catch(() => []);
      // An address with its number last ("pin friedrichstraße 43"), after places called so.
      const last = names && numberLast(input.value);
      const lastP = last && !last.place ? names.addresses(last.number, last.street, { bbox: box(), area: areaGeometry(), typing: true }).catch((err) => { logEvent("error", `address suggestions: ${err.message}`); return []; }) : [];
      const named = await fs;
      const at = last ? addressMatches((await lastP) || [], { ...last, prefix: true }) : [];
      const current = () => { const now = addressPrefix(input.value) ? null : pinNameIn(input.value); return now && !/^\d/.test(now) ? now : null; };
      if (names) {
        clearTimeout(searching);
        namesRead(`name suggestions for “${typed}”: ${named.length} places`);
        lastNamed = { typed, named };
        if (!current()) return hide(); // sent or cleared meanwhile
        if (current() !== typed) return; // typed on meanwhile: that has its own lookup
        const places = nameSuggestions(named, said(), 8, { near: map.getCenter().toArray() });
        knowWhere(places, named);
        const pins = [...places.slice(0, at.length ? 2 : 8), ...at].slice(0, 8);
        show(pins);
        const areas = await areasP;
        if (areas.length && current() === typed && shown === pins) show(withAreaPlaces(pins, areas, typed));
        return;
      }
      const areas = await areasP;
      const now = current();
      if (!now) return hide(); // sent, cleared or typed on meanwhile
      if (now !== typed) return; // typed on meanwhile: that has its own lookup
      show(withAreaPlaces(nameSuggestions(named, said(), 8, { near: map.getCenter().toArray() }), areas, now));
    }, names ? 30 : 200);
  };
  // Where the name index's places with no address are ("near King Street"), as it has them:
  // put where show() looks for them, so it looks up none (each pin by its name's nearest).
  const knowWhere = (pins, features) => {
    for (const c of pins) {
      const key = `${c.lng},${c.lat}`;
      if (streets.has(key)) continue;
      let best = null, bestD = 1e-3; // (degrees: ~100 m)
      for (const f of features) {
        if (!f.where || (f.properties.name !== c.label && f.properties.alt_name !== c.label)) continue;
        const [x, y] = f.point || f.geometry.coordinates;
        const d = Math.hypot(x - c.lng, y - c.lat);
        if (d < bestD) (best = f), (bestD = d);
      }
      streets.set(key, best ? best.where : "");
    }
  };
  // Places named as typed so far, the nearest first; only while the cursor is at the end.
  const suggestPlaces = () => {
    const at = input.selectionStart === input.value.length ? placeSlot(input.value) : null;
    if (!at) return hide();
    timer = setTimeout(async () => {
      const text = input.value;
      // Places to add to an area: its neighbours, not namesakes abroad ("add
      // sch…" in Kitchener: no Schenectady). With no area yet, any.
      const boxes = at.after === "add" ? state.spec.places.filter((p) => p.bbox).map((p) => p.bbox) : [];
      const within = boxes.length ? { bbox: unionBox(boxes), km: NEARBY_KM } : undefined;
      const found = await searchPlaces(at.typed, { near: map.getCenter().toArray(), within }).catch(() => []);
      if (input.value !== text) return; // typed on, sent or cleared meanwhile
      slot = at;
      // After "add", layers too: first if the words already read as one ("add parks").
      const layers = at.after === "add" ? layerSuggestions(state.catalog, at.typed).map((layer) => ({ layer })) : [];
      const places = found.slice(0, layers.length ? 5 : 8).map((place) => ({ place }));
      // Places first: the first (Enter's), then the layers, then the rest, so
      // the layers show without scrolling ("add sch": Schenectady, Schools, …).
      const items = placesFirst(at, state.catalog) ? [...places.slice(0, 1), ...layers, ...places.slice(1)] : [...layers, ...places];
      show(items);
      if (!items.length) hide();
    }, 120);
  };
  input.addEventListener("blur", hide);
  return {
    // The places picked for the message being sent (interpret's `picked`); the next starts afresh.
    takePicked() { const p = picked; picked = []; return p; },
    // Keys for the list while it shows; true if one was used.
    key(e) {
      if (list.hidden || !shown.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        sel = sel < 0 && e.key === "ArrowUp" ? shown.length - 1 : (sel + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
        show(shown);
        return true;
      }
      if (slot && e.key === "Tab") { e.preventDefault(); choose(shown[Math.max(0, sel)], false); return true; }
      if (e.key === "Enter" && sel >= 0) { e.preventDefault(); slot ? choose(shown[sel], true) : pick(shown[sel]); return true; }
      if (e.key === "Escape") { hide(); return true; }
      return false;
    },
  };
}

// ---------- what's here? (right-click) ----------
// Right-click anywhere for what OpenStreetMap has there, mapped or not: the
// nearest or smallest feature first, the others under it listed to pick from,
// in the "What's here" tab beside the map (on phones, the sheet's); at the
// click, a label naming the one picked.
// (While more is still coming.)
const SPIN = '<span class="spin" aria-hidden="true"></span>';
const herePopup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, maxWidth: "260px", className: "tagpop herepop" });
let hereAbort = null;
herePopup.on("close", () => { if (state.here) closeHere(); });
function closeHere() {
  hereAbort?.abort();
  state.here = null;
  setPick(null);
  if (herePopup.isOpen()) herePopup.remove();
  $("#herecard").replaceChildren();
  renderSide();
  refreshSheet();
}

function setPick(f) {
  map.getSource("pick")?.setData({ type: "FeatureCollection", features: f ? [{ type: "Feature", geometry: f.geometry, properties: {} }] : [] });
}
mapReady.then(() => {
  map.addSource("pick", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "pick:fill", type: "fill", source: "pick", filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]], paint: { "fill-color": "#f59e0b", "fill-opacity": 0.15 } });
  map.addLayer({ id: "pick:line", type: "line", source: "pick", filter: ["!", ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]]], paint: { "line-color": "#f59e0b", "line-width": 3, "line-opacity": 0.9 } });
  map.addLayer({ id: "pick:pt", type: "circle", source: "pick", filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]], paint: { "circle-radius": 8, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#f59e0b", "circle-stroke-width": 3 } });
});

function hereHTML(hits, sel) {
  const list = hits.length > 1
    ? `<ol class="here-list">${hits.map((f, i) => {
        const s = summarize(f.properties, { catalog: state.catalog });
        const t = headingOf(s);
        const k = s.title && s.kind ? ` <span>${escapeHTML(s.kind)}</span>` : "";
        return `<li${i === sel ? ' class="sel"' : ""} data-i="${i}">${escapeHTML(t)}${k}</li>`;
      }).join("")}</ol>`
    : "";
  return `${list}<div class="here-detail">${summaryHTML(summarize(hits[sel].properties, { catalog: state.catalog }), { openTags: true })}</div>`;
}

// Lng/lat to screen px, as map.project, for many points: on a flat map (no tilt
// or turn), Web Mercator by hand, without map.project's work for each point
// (a country's outline under a click: tens of thousands of them).
function screenProjector() {
  if (map.getPitch() !== 0 || map.getBearing() !== 0) return (c) => { const q = map.project(c); return [q.x, q.y]; };
  const world = 512 * 2 ** map.getZoom();
  const mx = (lng) => ((lng + 180) / 360) * world;
  const my = (lat) => { const s = Math.sin((Math.max(-85.051129, Math.min(85.051129, lat)) * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world; };
  const c = map.getCenter(), { clientWidth: w, clientHeight: h } = map.getContainer();
  const ox = mx(c.lng) - w / 2, oy = my(c.lat) - h / 2;
  return (p) => [mx(p[0]) - ox, my(p[1]) - oy];
}

async function whatsHere(e) {
  e.preventDefault?.();
  e.originalEvent?.preventDefault();
  tagPopup.remove(); tagPinned = false; highlight(null);
  // (Reopening the popup closes it first, and its close would end this lookup.)
  state.here = null;
  herePopup.remove();
  hereAbort?.abort();
  const abort = (hereAbort = new AbortController());
  const pt = e.point;
  // (Within 6 px of the click. Not 5 m as when the sidecar's lines were simplified to
  // ~5 m: they're as mapped now (#646, tools/goblin-rs/src/lossy.rs), and 5 m zoomed in
  // was the neighbours' buildings too, listed after the one clicked in.)
  const farTol = 6;
  const r = 12;
  const a = map.unproject([pt.x - r, pt.y + r]), b = map.unproject([pt.x + r, pt.y - r]);
  setPick(null);
  const card = $("#herecard");
  state.here = { at: e.lngLat };
  card.innerHTML = `<div class="muted">${SPIN}Looking up what’s here…</div>`;
  showSide("here");
  refreshSheet();
  showPane("here");
  // (The panel opening narrows the map: the place clicked stays under the cursor.)
  const moved = map.project(e.lngLat);
  if (Math.abs(moved.x - pt.x) + Math.abs(moved.y - pt.y) > 0.5) map.panBy([moved.x - pt.x, moved.y - pt.y], { animate: false });
  herePopup.setLngLat(e.lngLat).setHTML(`<div class="muted">${SPIN}Looking up…</div>`).addTo(map);
  const bbox = [a.lng, a.lat, b.lng, b.lat];
  const at = [e.lngLat.lng, e.lngLat.lat];
  // The one picked, drawn: a sidecar's road or path along the basemap's line of the same
  // kind (js/map/core/snap.js), where there's one all the way.
  const snapped = new Map();
  const drawnAs = (f) => {
    if (!f || !usingGoblin() || !/LineString/.test(f.geometry?.type || "") || f.properties["@type"] !== "way") return f;
    const cls = tileClass(f.properties);
    if (cls === undefined || !map.getSource("openmaptiles")) return f;
    if (!snapped.has(f.id)) {
      const lines = [];
      for (const r of map.querySourceFeatures("openmaptiles", { sourceLayer: "transportation" })) {
        const c = r.properties.class;
        if (cls !== null && c !== cls && !(cls === "rail" && c === "transit")) continue;
        if (r.geometry.type === "LineString") lines.push(r.geometry.coordinates);
        else if (r.geometry.type === "MultiLineString") lines.push(...r.geometry.coordinates);
      }
      const view = map.getBounds();
      const inside = (p) => view.contains(p);
      const parts = f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
      const moved = parts.map((l) => snapLine(l, lines, { inside }));
      snapped.set(f.id, moved.every(Boolean)
        ? { ...f, geometry: f.geometry.type === "LineString" ? { type: "LineString", coordinates: moved[0] } : { type: "MultiLineString", coordinates: moved } }
        : f);
    }
    return snapped.get(f.id);
  };
  const hitsOf = (features) => hitTest(features, screenProjector(), [pt.x, pt.y], { farTol }).slice(0, 15);
  // A pin at the feature picked (a point) or where clicked, named after it.
  const PIN_BUTTON = '<button class="small here-pin" title="Mark this spot on the map, with a note (a house to see, a hotel)">📍 Pin here</button>';
  // What's here first (quick); the boundaries around it when they come (slow).
  // (On the goblin sidecar, a quick first answer, then the long routes and huge shapes.)
  let things = null, bounds = null, failed = null, selId = null, partial = false;
  // (Worked out once for what's come, not again on each pick from the list.)
  let hitsFor = null, hitsAre = null;
  const render = () => {
    if (abort.signal.aborted) return;
    if (!things) return failed && (card.innerHTML = `<div class="muted">Couldn’t look that up: ${escapeHTML(failed.message)}</div>`);
    if (hitsFor?.[0] !== things || hitsFor?.[1] !== bounds) { hitsFor = [things, bounds]; hitsAre = hitsOf([...things, ...(bounds || [])]); }
    const hits = hitsAre;
    const waiting = bounds === null && !failed ? `<div class="muted here-more">${SPIN}Looking up the neighbourhood and town…</div>`
      : partial ? `<div class="muted here-more">${SPIN}Looking up long routes and big areas…</div>` : "";
    // (What's picked stays picked as more comes.)
    if (selId === null && partial && hits.length) selId = hits[0].id;
    const i = Math.max(0, hits.findIndex((f) => f.id === selId));
    card.innerHTML = (hits.length ? hereHTML(hits, i) : '<div class="muted">Nothing in OpenStreetMap here.</div>') + waiting + PIN_BUTTON;
    setPick(drawnAs(hits[i]) || null);
    // At the click: the one picked, and how many more are listed beside the map.
    const s = hits[i] && summarize(hits[i].properties, { catalog: state.catalog });
    const more = hits.length > 1 ? ` <span class="muted">+${hits.length - 1} more</span>` : "";
    herePopup.setHTML(hits[i] ? `<button class="here-label" title="What’s here: the list">${escapeHTML(headingOf(s))}${more}</button>` : '<span class="muted">Nothing here</span>');
    herePopup.getElement()?.querySelector(".here-label")?.addEventListener("click", () => { showSide("here"); showPane("here"); });
    card.querySelectorAll(".here-list li").forEach((li) => li.addEventListener("click", () => { selId = hits[+li.dataset.i].id; render(); }));
    card.querySelector(".here-pin")?.addEventListener("click", async () => {
      closeHere();
      const n = state.spec.pins?.length || 0;
      await addPin(pinAt(hits[i] || null, at), "pin here");
      // The new one ready for a note.
      if ((state.spec.pins?.length || 0) > n) focusPinCard(state.spec.pins.length - 1);
    });
  };
  const t0 = performance.now();
  const done = (what, n) => logEvent("app", `what's here at ${e.lngLat.lat.toFixed(5)},${e.lngLat.lng.toFixed(5)}: ${n} ${what} in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  // (On the goblin sidecar: the deepest tile's first, then the tiles above it but
  // their long routes and huge shapes, then everything. Each only if nothing fuller came.)
  let stage = 0;
  const first = (n, what) => (fs) => { if (stage >= n) return; stage = n; things = fs; partial = true; done(what, fs.length); render(); };
  if (usingGoblin()) {
    thingsIn(bbox, { signal: abort.signal, quick: "deepest" }).then(first(1, "features nearest"), () => {});
    thingsIn(bbox, { signal: abort.signal, quick: true }).then(first(2, "features first"), () => {});
  }
  thingsIn(bbox, { signal: abort.signal }).then((fs) => { stage = 3; things = fs; partial = false; done("features", fs.length); render(); }, (err) => { if (!abort.signal.aborted) { failed = err; partial = false; things ??= null; render(); } });
  boundariesIn(bbox, { signal: abort.signal }).then((fs) => { bounds = fs; done("boundaries", fs.length); render(); }, (err) => { if (!abort.signal.aborted) { bounds = []; logEvent("error", `what's here boundaries: ${err.message}`); render(); } });
}
// A long press is a phone's right-click. (iPhones send no contextmenu; Android
// sends one too, which is then skipped.)
const LONG_PRESS_MS = 500, LONG_PRESS_SLOP = 10;
let press = null, pressedAt = 0;
map.on("contextmenu", (e) => { if (Date.now() - pressedAt < 1000) { e.preventDefault?.(); e.originalEvent?.preventDefault(); return; } whatsHere(e); });
map.on("touchstart", (e) => {
  clearTimeout(press?.timer);
  press = null;
  if (e.originalEvent.touches.length !== 1) return;
  const start = e.point;
  press = { start, timer: setTimeout(() => {
    press.fired = true;
    pressedAt = Date.now();
    whatsHere({ point: start, lngLat: map.unproject(start) });
  }, LONG_PRESS_MS) };
});
map.on("touchmove", (e) => {
  if (!press || press.fired) return;
  if (e.originalEvent.touches.length !== 1 || Math.hypot(e.point.x - press.start.x, e.point.y - press.start.y) > LONG_PRESS_SLOP) { clearTimeout(press.timer); press = null; }
});
const endPress = (e) => {
  if (!press) return;
  clearTimeout(press.timer);
  // (The lift after a long press is not a tap: no click to close the popup.)
  if (press.fired) e.originalEvent?.preventDefault();
  press = null;
};
map.on("touchend", endPress);
map.on("touchcancel", endPress);

// The streets routes side by side run on, worked out once per loaded layer.
// (By the shapes it had then: whole ones are swapped in, in place, into every filtering of it.)
const shapesOf = (fc) => fc.features.map((f) => f.geometry);
const upToDate = (had, id, fc) => had && (resending.has(id) || fc.features.every((f, i) => f.geometry === had.shapes[i]));
const corridorCache = new WeakMap();
// The streets, and the routes' parts outside the area, seen zoomed out too: with the detail to
// be seen till the routes are drawn instead.
const farShapes = new WeakMap(); // a shape -> it with that detail
const farShape = (g) => farShapes.get(g) || farShapes.set(g, shapeAt(g, ROUTES_FROM)).get(g);
const STREETS_CELL = 2; // degrees: a square's streets are sent together
function streetsOf(streets, fc) {
  const outside = forMap({ features: fc.features.filter((f) => f.properties?._outside && f.geometry) }).features;
  return { ...streets, features: [...gathered(streets, STREETS_CELL).features, ...outside.map((f) => ({ ...f, geometry: farShape(f.geometry) }))] };
}
function corridorSource(fc, id) {
  if (!upToDate(corridorCache.get(fc), id, fc)) corridorCache.set(fc, { data: streetsOf(corridors(fc), fc), shapes: shapesOf(fc) });
  return corridorCache.get(fc).data;
}
// Routes drawn side by side: unseen (but there to hover) where their
// streets are drawn instead.
const routesOpacity = (o, id) => (routesDue.has(id) ? 0 : ["step", ["zoom"], 0, ROUTES_FROM, o]);

// Label features, per loaded layer and map view: areas are labelled in the
// part of them the map shows (js/map/core/labels.js), so labels move as you pan and zoom.
const labelCache = new WeakMap();
const mapView = () => {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
};
function labelSource(fc) {
  if (!fc) return { type: "FeatureCollection", features: [] };
  const view = mapView();
  const key = view.map((x) => x.toFixed(5)).join();
  const hit = labelCache.get(fc);
  if (hit?.key === key) return hit.data;
  const data = labelGeoJSON(insideOnly(fc), { view });
  labelCache.set(fc, { key, data });
  return data;
}

// Dots for a layer's small areas, per loaded layer and line width (each knows its zooms).
const markerCache = new WeakMap();
function markerSource(fc, style) {
  const width = style.width;
  if (!fc || !marksSmallAreas(style)) return { type: "FeatureCollection", features: [] };
  // (And the colouring: the dots carry their areas' colours, js/map/core/markers.js.)
  const key = `${width} ${style.colorBy} ${JSON.stringify(style.bins)}`;
  const hit = markerCache.get(fc);
  if (hit?.key === key) return hit.data;
  const data = areaMarkers(fc, markerSize(width));
  markerCache.set(fc, { key, data });
  return data;
}

// After a pan or zoom, label areas again for the new view.
// The labelled layers' labels: [{ l, data }]. A stand-in name (a playground's
// park: js/map/plugins/within) isn't said again where that park is labelled itself.
function labelledLayers() {
  const labelled = state.spec.layers.filter((l) => l.style.labels).map((l) => ({ l, data: labelSource(state.data.get(l.id)) }));
  const own = new Set(labelled.filter(({ l }) => l.style.visible).flatMap(({ data }) => data.features.filter((f) => !f.properties._standin && f.properties._ref).map((f) => f.properties._ref)));
  const repeat = (f) => f.properties._standin && own.has(f.properties._standinRef);
  for (const x of labelled) if (x.data.features.some(repeat)) x.data = { ...x.data, features: x.data.features.filter((f) => !repeat(f)) };
  return labelled;
}

function refreshLabels() {
  for (const { l, data } of labelledLayers()) sendData(`u:${l.id}:labels`, data);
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

// A lookup for the suggestions as you type ("pin …"), in the progress card
// (issue #129): its first time in an area it reads the area's data, which
// takes a while. Unlike setBusy it leaves Send alone, and it gives way to
// the app's own work (a layer being read) while there is some.
function lookupProgress(label) {
  if (!state.busy) progress.show({ label, detail: "opening the OpenStreetMap data…" });
  return {
    // As a layer's: 70% reading tiles, 30% assembling shapes.
    onProgress: (p) => {
      const f = p.total ? p.done / p.total : 0;
      if (!state.busy) progress.show({ label, fraction: p.phase === "tiles" ? 0.7 * f : 0.7 + 0.3 * f, detail: progressDetail(p) });
    },
    done: () => { if (!state.busy) progress.hide(); },
  };
}

// While busy, `label` is what's happening (shown in the progress card over
// the map), with optional `fraction` (0..1, null if unknown) and `detail`.
// When not busy, `label` is a short note under the composer.
function setBusy(b, label = "", { fraction = null, detail = "" } = {}) {
  state.busy = b;
  $("#send").disabled = b;
  $("#undo").disabled = b || !state.history.length;
  $("#status").textContent = b ? "" : label;
  $("#examples").hidden = b || !mapIsEmpty();
  if (!mapIsEmpty()) $("#log .recent-maps")?.remove(); // (a throwaway no more)
  if (b) progress.show({ label, detail, fraction });
  else progress.hide();
  // Saved at once, with its picture of what's been read (js/map/core/thumb.js): a
  // tab closed straight after may not finish a save it starts as it goes.
  if (!b) saver.flush();
}

// ---------- area ----------
// The area is the map view, unless places are named: then it is their
// outlines (from the place index and the OSM boundary relations).
const viewBbox = () => {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
};

// Show the area's box.
// (A box across 180°, #1315: east of w, past 180°, to e.)
const fitArea = (b) => map.fitBounds([[b[0], b[1]], [b[2] + (crosses(b) ? 360 : 0), b[3]]], { padding: fitPadding(), duration: 600 });

// Look up the places named, load their outlines, and set spec.bbox.
// Outlines on their way (readAhead): osm -> promise of the outline (null: none), or
// undefined if it couldn't be read (then resolveArea reads it as ever).
const outlinesAhead = new Map();
function readAhead(spec) {
  for (const p of spec.places) {
    if (typeof p === "string" || p.rest || p.circle || state.outlines.has(p.osm) || outlinesAhead.has(p.osm)) continue;
    outlinesAhead.set(p.osm, fetchOutline(p).catch(() => undefined));
  }
  if (spec.bbox) for (const l of spec.layers) if (!namesBrands(l)) warmLayer(l, spec.bbox);
}

// Outlines still being read (resolveArea with `later`): a promise, else null.
let outlinesLoading = null;

// `later`: don't wait for the places' outlines, only their boxes. The data is
// read for the box anyway, so fetchLayers starts at once and waits for the
// outlines only to keep what's in them (outlinesLoading).
async function resolveArea({ later = false } = {}) {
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
    if (!found.length) return resolveArea({ later });
  }
  if (!spec.bbox) {
    spec.bbox = areaBox(spec.places);
    fitArea(spec.bbox);
  }
  const loading = loadOutlines(spec, { quiet: later }).catch((err) => logEvent("error", `outlines: ${err.stack || err.message}`));
  if (!later) {
    await loading;
    return true;
  }
  outlinesLoading = loading;
  loading.then(() => { if (outlinesLoading === loading) outlinesLoading = null; });
  return true;
}

// The places' outlines into state.outlines, then drawn. `quiet`: no busy line
// (fetchLayers has its own).
async function loadOutlines(spec, { quiet = false } = {}) {
  const busy = quiet ? () => {} : setBusy;
  for (const p of spec.places) {
    if (state.outlines.has(p.osm)) continue;
    // (One read of a place's outline, however many ask while it's read.)
    if (!outlinesReading.has(p.osm)) outlinesReading.set(p.osm, readOutline(p, busy).finally(() => outlinesReading.delete(p.osm)));
    await outlinesReading.get(p.osm);
  }
  if (state.spec === spec) renderArea();
}

const outlinesReading = new Map(); // osm -> promise, while its outline is read

// A place's outline into state.outlines (null: its box).
async function readOutline(p, busy) {
  // The rest of a big place (js/map/core/parts.js): its outline less its
  // parts'; a downtown circle (js/map/core/downtown.js): within its city's.
  if (p.rest || p.circle) {
    busy(true, `Loading ${p.name}`, { detail: "reading its outline…" });
    try { state.outlines.set(p.osm, await (p.rest ? restOutline(p.rest) : circleOutline(p.circle))); } catch (err) {
      logEvent("error", `outline of ${p.osm}: ${err.stack || err.message}`);
      state.outlines.set(p.osm, null); // its box
    }
    return;
  }
  busy(true, `Loading ${p.name}`, { detail: "reading its OpenStreetMap data…" });
  try {
    const onProgress = (x) => busy(true, `Loading ${p.name}`, { fraction: x.total ? x.done / x.total : null, detail: `${x.phase === "tiles" ? "tile" : "outline"} ${x.done} of ${x.total}` });
    const ahead = outlinesAhead.get(p.osm);
    outlinesAhead.delete(p.osm);
    const got = ahead ? await ahead : undefined;
    state.outlines.set(p.osm, got !== undefined ? got : await fetchOutline(p, { onProgress }));
  } catch (err) {
    logEvent("error", `outline of ${p.osm}: ${err.stack || err.message}`);
    state.outlines.set(p.osm, null); // fall back to its box
  }
}

// The area as (Multi)Polygons, or null for the map view (no clipping: the
// data was read for the view's box).
function areaGeometry() {
  const places = state.spec.places.filter((p) => typeof p !== "string");
  return places.length ? places.map((p) => state.outlines.get(p.osm) || boxPolygon(p.bbox)) : null;
}

// ---------- hillshading (js/map/core/relief.js) ----------
// On or off as the map says (spec.hillshade), else by how hilly the area is:
// its share of steep ground, worked out once for each area box.
function areaKey() {
  return JSON.stringify(state.spec.bbox);
}
function steepNow() {
  const v = steepShares.get(areaKey());
  return typeof v === "number" ? v : null;
}
function shadingOn() {
  return shading(state.spec.hillshade, steepNow());
}

async function checkRelief() {
  const key = areaKey();
  const bbox = state.spec.bbox;
  if (!bbox || steepShares.has(key)) return;
  // (Across 180°: big places, the Pacific's, #1315.)
  if (crosses(bbox)) { steepShares.set(key, null); return; }
  // Tiles about the area's size: finer for a town, coarser for a region.
  const fit = Math.floor(Math.log2(720 / Math.max(boxWidth(bbox), bbox[3] - bbox[1])));
  // Wider than two zoom-8 tiles (a state: dozens of tiles, megabytes, and
  // slopes too coarse to trust): not worked out.
  if (fit < 8) {
    steepShares.set(key, null);
    logEvent("app", "steep ground: not worked out for an area this big");
    return;
  }
  const z = Math.min(12, fit);
  sampler ||= createSampler(browserTileLoader());
  const job = steepShare((p) => sampler.heightAt(p, z).catch(() => null), bbox);
  steepShares.set(key, job);
  try {
    const share = await job;
    steepShares.set(key, share);
    logEvent("app", `steep ground: ${share === null ? "unknown" : `${Math.round(share * 100)}%`} of the area (shaded by default from ${STEEP_SHARE * 100}%)`);
  } catch (err) {
    steepShares.delete(key);
    logEvent("error", `steep ground: ${err.message}`);
  }
  if (areaKey() === key) {
    renderShading();
    setCredits();
  }
}

function renderShading() {
  if (!mapLoaded) return;
  const on = shadingOn();
  if (on && !map.getLayer("hillshade")) {
    if (!map.getSource("terrain")) map.addSource("terrain", { type: "raster-dem", tiles: [TERRAIN_URL], tileSize: 512, encoding: "terrarium", maxzoom: 15 });
    map.addLayer({ id: "hillshade", type: "hillshade", source: "terrain", paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#5b6470", "hillshade-highlight-color": "#ffffff", "hillshade-accent-color": "#5b6470" } }, shadeBefore);
  } else if (!on && map.getLayer("hillshade")) map.removeLayer("hillshade");
  // The legend's switch: shown when shading, or where there's some steep ground to shade.
  const btn = $("#shadetoggle");
  const steep = steepNow();
  btn.hidden = !on && !(steep !== null && steep >= STEEP_SHARE / 2);
  btn.textContent = `⛰ shading ${on ? "on" : "off"}${typeof state.spec.hillshade === "boolean" ? "" : " (auto)"}`;
  btn.title = `Hillshading ${on ? "on" : "off"}${typeof state.spec.hillshade === "boolean" ? "" : `, as the area is ${on ? "" : "not "}hilly`}: click to turn it ${on ? "off" : "on"}`;
}

function toggleShading() {
  const on = !shadingOn();
  state.history = [...state.history.slice(-29), { spec: structuredClone(state.spec), text: `hillshading ${on ? "on" : "off"}` }];
  state.spec.hillshade = on;
  logEvent("app", `hillshading ${on ? "on" : "off"} (legend)`);
  saver.schedule();
  renderMap();
  renderPanel();
}

const SCRIM_OPACITY = 0.6;
const OUTSIDE_COLOR = "#6b7280"; // Tailwind gray-500; lighter under the scrim

// The outline the map has: sent again only when it changes (France's is 48k points, for
// MapLibre to cut into tiles each time).
let drawnOutline;
function renderArea() {
  const spec = state.spec;
  const area = areaGeometry();
  // Its edge: one outline round places that overlap (js/shared/area.js areaOutline).
  const outline = area ? areaOutline(area) : null;
  const data = { type: "FeatureCollection", features: area ? [{ type: "Feature", properties: {}, geometry: edgeLines(outline) }] : [] };
  // A scrim over everything outside the area: what's there (the rest of a
  // route, the next town) stays visible but recedes.
  const outside = () => ({ type: "FeatureCollection", features: area ? [{ type: "Feature", properties: {}, geometry: outsideArea(area) }] : [] });
  if (map.getSource("area")) {
    if (outline !== drawnOutline) {
      map.getSource("area").setData(data);
      map.getSource("outside").setData(outside());
      drawnOutline = outline;
    }
  } else if (mapLoaded) {
    map.addSource("area", { type: "geojson", data });
    map.addSource("outside", { type: "geojson", data: outside() });
    drawnOutline = outline;
    // (Not antialiased: its edges at ±180°, the world's, met in a thin white line across an area
    // there (Fiji's, #1315). The area's dashed line is drawn over its other edges.)
    map.addLayer({ id: "scrim", type: "fill", source: "outside", paint: { "fill-color": "#fff", "fill-opacity": SCRIM_OPACITY, "fill-antialias": false } }, labelsBefore);
    map.addLayer({ id: "area", type: "line", source: "area", paint: { "line-color": "#333", "line-width": 1.5, "line-opacity": 0.6, "line-dasharray": [4, 2] } }, labelsBefore);
  }
  // In the legend, under the title: "Victoria · Esquimalt", × on hover.
  const chips = $("#areachips");
  chips.replaceChildren(
    ...(spec.places.length
      ? spec.places.map((p, i) => el("span", { class: "place", title: typeof p === "string" ? "not looked up yet" : describePlace(p) },
          typeof p === "string" ? p : p.name,
          el("button", { title: "remove from the area", onclick: () => setPlaces(spec.places.filter((_, j) => j !== i)) }, "✕")))
      : [el("span", { class: "place view", title: "Layers show what's in the map view" }, "map view")]),
  );
  // With no area and nothing on the map yet, the search is open: pick a place first.
  if (!spec.places.length && !spec.layers.length) $("#areasearch").hidden = false;
  else if (document.activeElement !== $("#areainput") && !$("#areainput").value) $("#areasearch").hidden = true;
  updateReloadButton();
  renderShading();
  checkRelief();
}

// In map-view mode, offer to re-read the layers once the view has moved.
function updateReloadButton() {
  const s = state.spec;
  const moved = s.bbox && viewBbox().some((v, i) => Math.abs(v - s.bbox[i]) > 1e-6);
  $("#reloadview").hidden = !(moved && !s.places.length && s.layers.length);
}

// `offerParts`: a big place just picked may offer its parts (see holdForParts).
async function setPlaces(places, { offerParts = false } = {}) {
  if (state.busy) return;
  state.spec.places = places;
  state.spec.bbox = null;
  prepareNames();
  logEvent("app", `area → ${describeArea(state.spec)}`);
  await timed("from picking the place", async () => {
    await refetchAll(false, { offerParts });
    setBusy(false);
  });
}

async function reloadForView() {
  if (state.busy) return;
  state.spec.bbox = viewBbox();
  await timed("from the click", async () => {
    await refetchAll();
    setBusy(false);
  });
}

// Place search box with suggestions as you type.
function setupAreaSearch() {
  const input = $("#areainput");
  const list = $("#areasugg");
  let results = [];
  let sel = 0; // the highlighted suggestion: Enter picks it; up and down move it
  let timer;
  const hide = () => { list.hidden = true; };
  const render = () => {
    list.replaceChildren(...results.map((p, i) => el("li", { class: i === sel ? "sel" : "", "aria-selected": String(i === sel), onmousedown: (e) => { e.preventDefault(); pick(p); } }, describePlace(p))));
    list.children[sel]?.scrollIntoView({ block: "nearest" });
  };
  const pick = (p) => {
    input.value = "";
    hide();
    if (!state.spec.places.some((x) => x.osm === p.osm)) setPlaces([...state.spec.places, p], { offerParts: true });
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value;
      const r = await searchPlaces(q, { near: map.getCenter().toArray() }).catch(() => []);
      if (q !== input.value) return; // typed on meanwhile
      results = r;
      sel = 0;
      render();
      list.hidden = !r.length;
    }, 120);
  });
  // "+ place" opens the search; it closes again once a place is picked or you leave it.
  const box = $("#areasearch");
  const close = () => { if (state.spec.places.length || state.spec.layers.length) box.hidden = true; };
  $("#addplace").onclick = () => { box.hidden = false; input.focus(); };
  $("#shadetoggle").onclick = toggleShading;
  input.addEventListener("keydown", (e) => {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length && !list.hidden) {
      e.preventDefault();
      sel = (sel + (e.key === "ArrowDown" ? 1 : results.length - 1)) % results.length;
      render();
    }
    if (e.key === "Enter" && results.length && !list.hidden) { pick(results[sel] ?? results[0]); close(); }
    if (e.key === "Escape") { hide(); input.value = ""; close(); }
  });
  input.addEventListener("blur", () => { hide(); if (!input.value) close(); });
  list.addEventListener("mousedown", () => setTimeout(close));
}

// ---------- data ----------
// Exclude a feature from its layer, or bring one back (ref null: all of them).
// Undo-able; the loaded data is filtered again, nothing is read again.
// A stops layer may show only the stops of the routes drawn (visible route
// layers); with no routes on the map, every stop.
function refilter(l) {
  const routes = state.spec.layers.filter((r) => r.tags.type === "route" && r.style.visible && state.data.has(r.id));
  const only = l.style.onRoutes && isStopLayer(l) && routes.length ? routeStops(routes.map((r) => state.data.get(r.id))) : null;
  // Its filters (js/map/core/where.js), on its fields' values.
  const fields = state.fields.get(l.id) || [];
  const keep = filterTest(l.where, fields);
  // A filter on a size (js/map/plugins/size): every thing measured first, whole
  // (a trail in pieces, by its whole length), not only those already drawn.
  // Filtered: all of them joined first too, for how many things there are in
  // all (the legend's "10 of 216": a trail in pieces is one, js/map/core/layerbar.js).
  let total = null;
  if (keep) {
    const all = joinPieces(withoutExcluded(state.data.get(l.id), l.exclude, only));
    if ((l.where || []).some((w) => fieldByKey(w.field, fields)?.measured)) measure(all);
    total = thingCount(insideOnly(all).features);
  }
  const fc = measure(markDirections(joinPieces(withoutExcluded(state.data.get(l.id), l.exclude, only, keep)), l));
  const shown = thingCount(insideOnly(fc).features);
  fc._count = { shown, total: total ?? shown };
  state.data.set(l.id, fc);
  // Number fields' ranges, from the values drawn (js/map/plugins/index.js).
  if (state.fields.has(l.id)) state.fields.set(l.id, fitFields(state.fields.get(l.id), fc.features, l.style.bins));
  state.status.set(l.id, `${insideOnly(fc).features.length} features${fc._filtered ? ` · ${fc._filtered} filtered out` : ""}`);
}
// Set a layer's filters (js/map/core/where.js): undo-able; the loaded data is filtered again.
function setWhere(l, where, what) {
  const before = structuredClone(state.spec);
  if (where.length) l.where = where; else delete l.where;
  state.history = [...state.history.slice(-29), { spec: before, text: what }];
  logEvent("app", `${l.id}: ${what}`);
  if (state.data.has(l.id)) refilter(l);
  renderMap();
  renderPanel();
  $("#undo").disabled = state.busy || !state.history.length;
}

// The layer's filters ("show only"), in its panel and only there (#171): a
// card each that reads as a phrase, its controls by the kind of field
// (js/map/core/where.js filterCard): values to pick as chips (open now, what a
// park has, cuisine), a number at least or at most, or blank / has a value.
// The fields that break the layer down (field.breakdown) always have theirs,
// so the breakdown is the filter; "+ Filter by…" adds one for the others.
let filterDraft = null; // { layer, field, op? }: a card picked from "+ Filter by…", nothing chosen in it yet
const TOP_CHOICES = 8; // a field with more values: chips for the commonest and those picked, the rest behind "+ N more"
const moreShown = new Set(); // "layer field": its cards showing all their values
// The fields a layer can be filtered by. (Not those that are only a popup's words: open now's "now", "until 9 pm".)
// (Nor, till one's filtered by, a tag so few have that only a message names it: js/map/plugins/tags.)
const filterFields = (l) => (state.fields.get(l.id) || []).filter((f) => f.label && f.filter !== false && (!f.unlisted || l.where?.some((w) => w.field === f.key)));
// Shown of all, by the features drawn: { shown, total }, or null while loading.
function filteredCount(l) {
  const fc = state.data.get(l.id);
  if (!fc) return null;
  if (fc._count) return fc._count;
  const shown = insideOnly(fc).features.length;
  return { shown, total: shown + (fc._filtered || 0) };
}
// The layer's filters in words: "open now; cuisine Indian or Italian".
const filtersText = (l) => (l.where || []).map((w) => describeFilter(w, filterFields(l).find((f) => f.key === w.field))).join("; ");
// The layer's panel, at its filters (the legend's "10 of 216", its ⋯ menu, the editor's link).
function showFilters(id) {
  inspect(id);
  requestAnimationFrame(() => {
    const box = $("#layerinfo .filters");
    if (!box) return;
    box.scrollIntoView({ block: "nearest" });
    box.classList.remove("flash");
    void box.offsetWidth; // (to play it again)
    box.classList.add("flash");
  });
}
function filterSection(l) {
  const fields = filterFields(l);
  if (!fields.length) return null;
  const byKey = (k) => fields.find((f) => f.key === k);
  const where = l.where || [];
  const fc = state.data.get(l.id);
  const all = fc?._all || fc;
  // (The values to pick, and their counts, come from everything the layer read, not what the filters leave.)
  const choicesOf = (f) => filterChoices(f, all?.features || []);
  const set = (w2, what) => setWhere(l, w2, what);
  const draft = filterDraft?.layer === l.id && byKey(filterDraft.field) && !where.some((w) => w.field === filterDraft.field) ? filterDraft : null;
  if (filterDraft && !draft) filterDraft = null;
  // Those always shown: the breakdowns (not the colours: the colours' own rows pick those).
  const standing = fields.filter((f) => f.breakdown && f.key !== l.style.colorBy && filterCard(f).kind === "classes" && choicesOf(f).some((c) => c.count));
  const close = (fieldKey, i) => () => {
    if (filterDraft?.field === fieldKey) filterDraft = null;
    if (i === null) return renderPanel();
    const w = where[i];
    set(where.filter((_, j) => j !== i), `unfilter ${describeFilter(w, byKey(w.field))}`);
  };
  // ✕ on those that filter, or were just added; a breakdown's card stays, with nothing picked.
  const card = (fieldKey, i, ...body) => el("div", { class: "fcard" },
    i !== null || draft?.field === fieldKey ? el("button", { class: "icon rm", title: i === null ? "remove this" : "remove this filter", onclick: close(fieldKey, i) }, "✕") : null, ...body);

  // Values to pick: all of them as chips, or (many) the commonest and those picked, and "+ N more" for the rest.
  const classCard = (f, w, i) => {
    const picked = w?.value || [];
    // (Values nothing has, as of now, aren't offered: "hours not understood" when every hour is read.)
    const choices = choicesOf(f).filter((c) => c.count || picked.includes(c.value));
    const shape = filterCard(f, choices.length);
    const toggle = (v) => {
      const w2 = toggleValue(where, f.key, v);
      const now = w2.find((x) => x.field === f.key);
      // The last one unpicked: one added from "+ Filter by…" stays, empty, until its ✕.
      filterDraft = now || standing.includes(f) ? null : { layer: l.id, field: f.key };
      set(w2, now ? `filter ${describeFilter(now, f)}` : `unfilter ${f.label}`);
    };
    const chip = (c) => el("button", { class: `fchip${picked.includes(c.value) ? " on" : ""}`, title: picked.includes(c.value) ? "unpick" : picked.length ? (w?.op === "all" ? "these must have this too" : "show these too") : "show only these", onclick: () => toggle(c.value) },
      c.label, el("span", { class: "n" }, c.count.toLocaleString("en")));
    const head = [];
    if (shape.label) head.push(el("span", { class: "flabel" }, f.label));
    // "any of / all of", once two are picked from a list.
    if (shape.match && picked.length > 1) head.push(el("select", { class: "fmatch", title: "any of: one of them is enough; all of: each must be there",
      onchange: (e) => { const w2 = setMatch(where, f.key, e.target.value); set(w2, `filter ${describeFilter(w2.find((x) => x.field === f.key), f)}`); } },
      el("option", { value: "in", selected: w?.op !== "all" }, "any of"), el("option", { value: "all", selected: w?.op === "all" }, "all of")));
    const k = `${l.id} ${f.key}`;
    const open = moreShown.has(k);
    // (And always those with none: "no cuisine given".)
    const shown = shape.many && !open ? choices.filter((c, j) => j < TOP_CHOICES || picked.includes(c.value) || (f.missing !== undefined && c.value === f.missing)) : choices;
    const more = shape.many ? el("button", { class: "fmore", onclick: () => { if (open) moreShown.delete(k); else moreShown.add(k); renderSide(); } },
      open ? "fewer" : `+ ${(choices.length - shown.length).toLocaleString("en")} more`) : null;
    return card(f.key, i ?? null, head.length ? el("div", { class: "frow" }, ...head) : null, el("div", { class: "frow chips" }, ...shown.map(chip), more));
  };

  // A number at least / at most, or blank / has a value.
  const NUM_OPS = [">=", "<=", "blank", "set"];
  const numberCard = (f, w, i) => {
    const op = w?.op || draft?.op || ">=";
    const save = (op2, v) => {
      const keep = where.filter((_, j) => j !== i);
      if ((op2 === ">=" || op2 === "<=") && !Number.isFinite(v)) { filterDraft = { layer: l.id, field: f.key, op: op2 }; return i === null ? renderPanel() : set(keep, `unfilter ${f.label}`); }
      filterDraft = null;
      const w2 = { field: f.key, op: op2, ...(op2 === ">=" || op2 === "<=" ? { value: v } : {}) };
      set(addFilter(keep, w2), `filter ${describeFilter(w2, f)}`);
    };
    const num = op === ">=" || op === "<=";
    // (Out of the box first: the panel isn't rebuilt under the cursor.)
    const input = num ? el("input", { type: "number", step: "any", class: "fnum", value: w && Number.isFinite(w.value) ? w.value : "", placeholder: "number",
      title: "press Enter, or click elsewhere, to apply", onchange: (e) => { e.target.blur(); save(op, parseFloat(e.target.value)); } }) : null;
    const sel = el("select", { onchange: (e) => save(e.target.value, w?.value) }, NUM_OPS.map((o) => el("option", { value: o, selected: o === op }, OP_WORDS[o])));
    return card(f.key, i ?? null, el("div", { class: "frow" }, el("span", { class: "flabel" }, f.label), sel, input,
      num && w && f.format ? el("span", { class: "muted" }, f.format(w.value)) : null));
  };

  // Text: blank or has a value.
  const textCard = (f, w, i) => {
    const sel = el("select", { onchange: (e) => { filterDraft = null; const w2 = { field: f.key, op: e.target.value }; set(addFilter(where.filter((_, j) => j !== i), w2), `filter ${describeFilter(w2, f)}`); } },
      w ? null : el("option", { value: "", selected: true, disabled: true }, "choose…"),
      ["blank", "set"].map((o) => el("option", { value: o, selected: w?.op === o }, OP_WORDS[o])));
    return card(f.key, i ?? null, el("div", { class: "frow" }, el("span", { class: "flabel" }, f.label), sel));
  };

  // "drop amtrak" (from the chat): values hidden, each with its ✕.
  const hiddenCard = (f, w, i) => card(f.key, i, el("div", { class: "frow" }, el("span", { class: "flabel" }, f?.label || w.field), el("span", { class: "muted" }, "not")),
    el("div", { class: "frow chips" }, w.value.map((v) => el("button", { class: "fchip on", title: "show these again", onclick: () => {
      const rest = w.value.filter((x) => x !== v);
      set(rest.length ? where.map((x, j) => (j === i ? { ...w, value: rest } : x)) : where.filter((_, j) => j !== i), `unfilter ${f?.label || w.field}: not ${v}`);
    } }, `${f?.classes?.find((c) => c.value === v)?.label ?? v} ✕`))));

  const cardFor = (f, w, i) => {
    if (w?.op === "out") return hiddenCard(f, w, i);
    if (w?.op === "blank" || w?.op === "set") return f.type === "number" ? numberCard(f, w, i) : textCard(f, w, i);
    const shape = filterCard(f);
    return shape.kind === "number" ? numberCard(f, w, i) : shape.kind === "classes" ? classCard(f, w, i) : textCard(f, w, i);
  };
  // The breakdowns first, in their order (with their filter, if any), then the other filters, then one just added.
  const used = new Set();
  const cards = [];
  for (const f of standing) {
    const i = where.findIndex((w) => w.field === f.key && w.op !== "out" && w.op !== "blank" && w.op !== "set");
    if (i >= 0) used.add(i);
    cards.push(classCard(f, i >= 0 ? where[i] : null, i >= 0 ? i : null));
  }
  where.forEach((w, i) => { if (!used.has(i) && byKey(w.field)) cards.push(cardFor(byKey(w.field), w, i)); });
  if (draft && !standing.some((f) => f.key === draft.field)) cards.push(cardFor(byKey(draft.field), null, null));

  // "+ Filter by…": the fields not filtered yet (a number may take a second bound).
  // (Not a number none of its things has: a points layer's area.)
  const feats = state.data.get(l.id)?.features || [];
  const anyNumber = (f) => feats.some((x) => Number.isFinite(f.value ? f.value(x.properties) : x.properties?.[f.prop]));
  const free = fields.filter((f) => f.type === "number" ? where.filter((w) => w.field === f.key).length < 2 && anyNumber(f) : !where.some((w) => w.field === f.key))
    .filter((f) => f.key !== draft?.field && !standing.includes(f));
  const hint = (f) => { const k = filterCard(f).kind; if (k === "number") return "a number"; if (k === "text") return "blank or not"; const n = choicesOf(f).filter((c) => c.count).length; return `${n} choice${n === 1 ? "" : "s"}`; };
  const adder = free.length ? el("select", { class: "fby", title: "show only the ones that pass a test on one of the layer's facts", onchange: (e) => { filterDraft = { layer: l.id, field: e.target.value }; renderPanel(); } },
    el("option", { value: "", selected: true, disabled: true }, "+ Filter by…"),
    ...groupedOptions(free, (f) => el("option", { value: f.key }, `${f.label} · ${hint(f)}`))) : null;
  return el("div", { class: "filters" }, ...cards, adder);
}
// "show all ✕": every filter off at once.
const clearFilters = (l) => { filterDraft = null; setWhere(l, [], "show all"); };

function setExcluded(l, props, out) {
  const ref = featureRef(props);
  const before = structuredClone(state.spec);
  const name = props.name || props.ref || ref;
  l.exclude = (l.exclude || []).filter((e) => e.ref !== ref);
  if (out) l.exclude.push({ ref, name });
  if (!l.exclude.length) delete l.exclude;
  state.history = [...state.history.slice(-29), { spec: before, text: `${out ? "exclude" : "restore"} ${name}` }];
  logEvent("app", `${l.id}: ${out ? "excluded" : "restored"} ${ref} (${name})`);
  if (state.data.has(l.id)) refilter(l);
  tagPopup.remove(); tagPinned = false; highlight(null);
  renderMap();
  renderPanel();
  $("#undo").disabled = state.busy || !state.history.length;
}

// `suggest`: layers the user just asked for (true: all of `ids`, or a Set
// of some): offer places to show what they cut whole (see suggestPlaces).
// `offerParts`: a big place in the area may offer its parts first, and the
// layers wait for the answer (see holdForParts).
async function fetchLayers(ids, { suggest = false, offerParts = false } = {}) {
  if (downtownWanted && (await holdForDowntown(ids, suggest))) return;
  if (offerParts && (await holdForParts(ids, suggest))) return;
  // A big place's parts still to choose: these wait too, not read for all of
  // it. Its place no longer in the area (the map moved on): those waiting
  // are read for the area as it is now, with these.
  if (partsOffer && cardOn("layers", { place: partsOffer.place, places: state.spec.places }) === "release") {
    ({ ids, suggest } = heldWith(partsOffer.release(), ids, suggest));
    ids = ids.filter((id) => state.spec.layers.some((l) => l.id === id));
  } else if (partsOffer && ids.length) return partsOffer.hold(ids, suggest);
  const spec = state.spec;
  // The area once its outlines are in (resolveArea with `later`): the data is
  // read for its box meanwhile, and kept to it after.
  const areaReady = (outlinesLoading || Promise.resolve()).then(() => areaGeometry());
  const layers = ids.map((id) => spec.layers.find((x) => x.id === id)).filter(Boolean);
  const n = layers.length;
  if (!n) return;
  // All at once (issue #277): they share tiles, and one's lookups wait on the
  // network while another's run. Each layer's share of the bar, done so far.
  const done = layers.map(() => 0);
  // Each one's latest progress: the line shows them all, summed, not whichever
  // spoke last (a jumping "tile M of N").
  // And what each is doing after its tiles ("finding outlines"; true: reading them, null: done).
  const tiles = layers.map(() => null), shapes = layers.map(() => null), steps = layers.map(() => true);
  let left = n;
  const busy = (detail) => setBusy(true, n > 1 ? `Reading ${n} layers (${n - left} done)` : `Reading ${layers[0].label || layers[0].conceptName}`, { fraction: done.reduce((a, b) => a + b, 0) / n, detail });
  for (const l of layers) state.status.set(l.id, "loading…");
  renderPanel();
  busy("opening the OpenStreetMap data…");
  await Promise.all(layers.map(async (l, i) => {
    const id = l.id;
    try {
      // Rough split of a layer's time: 70% reading its tiles, 30% assembling
      // relations (boundaries, routes), which may download more tiles.
      const onProgress = (p) => {
        const f = p.total ? p.done / p.total : 0;
        if (p.phase === "step") steps[i] = p.step;
        else {
          done[i] = p.phase === "tiles" ? 0.7 * f : 0.7 + 0.3 * f;
          (p.phase === "tiles" ? tiles : shapes)[i] = p;
        }
        busy(layersDetail(tiles, shapes, steps));
      };
      const t0 = performance.now();
      // A list of brands ("@grocery-brands"): the map's countries' (issue #7).
      let asked = l;
      if (namesBrands(l)) {
        const lists = await state.brandLists, codes = await mapCountries(spec.places, lists?.countries, { bbox: spec.bbox });
        asked = withBrands(l, codes, lists);
        logEvent("data", `${l.id} brands: ${codes.join(", ") || "none, no country known"}`);
      }
      // Drawn as read, while its facts are looked up
      // (issue #286); not when it's filtered or coloured by one of those facts.
      // (Plugins' layers use the area to read: they wait for it.)
      const early = l.source ? await areaReady : undefined;
      let read = false; // (drawn whole from then on)
      const onFirst = l.where?.length || l.style?.colorBy ? undefined : (fc) => areaReady.then(async (area) => {
        // (read: not its status, which refilter sets: it was never drawn early, #976.)
        const wanted = () => !read && state.spec === spec && spec.layers.includes(l);
        if (!wanted()) return;
        // (In slices, #972: asked again after, as it may be drawn whole, or gone, by then.)
        const kept = area ? await inSlices(clipSteps(fc, area)) : fc;
        if (!wanted()) return;
        state.data.set(id, kept);
        refilter(l);
        // (Which dots show, on a turn of its own, as below.)
        await pause();
        if (!wanted()) return;
        thinLayer(id, state.data.get(id));
        await pause();
        if (wanted()) renderMap();
      });
      const { geojson: all, stats, fields, later } = await fetchLayer(asked, spec.bbox, { onProgress, heightAt, area: early, cut: areaReady, onFirst });
      read = true;
      const area = await areaReady;
      state.data.set(id, area ? await inSlices(clipSteps(all, area)) : all);
      if (all.least) state.least.set(id, { least: all.least, big: state.data.get(id), box: null });
      else state.least.delete(id);
      state.fields.set(id, fields);
      // More facts once drawn (base lifts from heights: js/map/plugins/lifts/index.js).
      for (const more of later) more.then((changes) => laterFactsSoon(l, changes)).catch((err) => logEvent("error", `${l.id} facts: ${err.message}`));
      refilter(l);
      const count = insideOnly(state.data.get(id)).features.length;
      // A plugin's layer with nothing here: why, if it says (census tracts: cities only).
      if (!count && emptyNote(l)) say("sys", `${l.id} (${l.label}): ${emptyNote(l)}`);
      logEvent("data", `${l.id} ${layerKey(l)}: ${count} features (${stats.read ?? all.features.length} before keeping the area) in ${((performance.now() - t0) / 1000).toFixed(1)}s ${JSON.stringify(stats)}`);
      await pause(); // (before it's drawn, #972; and which of its dots show, worked out first)
      if (state.data.has(id)) thinLayer(id, state.data.get(id));
      await pause();
      if (all.least) smallView(); // (zoomed in already)
    } catch (err) {
      state.status.set(id, "error");
      logEvent("error", err.stack || err.message);
      say("sys", `${l.id} (${l.conceptName}): ${err.message}`);
    }
    done[i] = 1;
    left--;
    steps[i] = null;
    if (left) busy(layersDetail(tiles, shapes, steps));
    renderMap();
    renderPanel();
    if ((suggest === true || suggest?.has?.(id)) && state.data.has(id)) suggestPlaces(l);
  }));
  // (A turn for the page before the map is saved with its picture, #959: still busy.)
  await pause();
}

// `suggest`, `offerParts`: see fetchLayers.
async function refetchAll(suggest = false, { offerParts = false } = {}) {
  state.data.clear();
  if (!(await resolveArea({ later: true }))) return;
  await fetchLayers(state.spec.layers.map((l) => l.id), { suggest, offerParts });
}

// ---------- chat ----------
// Put the map back as it was before the last chat change.
async function undo() {
  const last = state.history.pop();
  if (!last) {
    say("sys", "Nothing to undo.");
    return;
  }
  const now = state.spec;
  const shows = (spec, id) => layerKey(spec.layers.find((l) => l.id === id));
  const placesChanged = JSON.stringify(now.places) !== JSON.stringify(last.spec.places);
  state.spec = last.spec;
  syncCounter(state.spec);
  // Data stays for layers that show the same thing as before.
  for (const id of [...state.data.keys()]) if (shows(now, id) !== shows(state.spec, id)) state.data.delete(id);
  for (const l of state.spec.layers) if (state.data.has(l.id)) refilter(l);
  logEvent("app", `undo: "${last.text}"`);
  say("sys", `Undid “${last.text}”.`);
  renderPanel();
  renderMap();
  saver.schedule();
  // Back to the area before: show it, as moving there did.
  if (placesChanged && state.spec.bbox) fitArea(state.spec.bbox);
  if (placesChanged) await refetchAll();
  else {
    const missing = state.spec.layers.filter((l) => !state.data.has(l.id)).map((l) => l.id);
    if (missing.length && (await resolveArea({ later: true }))) await fetchLayers(missing);
  }
}

// Suggestions as a message is typed (setupPinSuggest): pins, and places.
let chatSuggest = null;

// How long a message took: from Enter, or for a link that asks for a map (?q=),
// from the page's start, until the map is drawn and idle. Shown in the chat (on
// this branch, with which data answered).
let timeFromLoad = false;
const mapSettled = () => new Promise((resolve) => {
  const t = setTimeout(resolve, 30000);
  map.once("idle", () => { clearTimeout(t); resolve(); });
  map.triggerRepaint();
});
async function showElapsed(t0, since) {
  await mapSettled();
  const s = ((performance.now() - t0) / 1000).toFixed(1);
  const text = `⏱ ${s} s ${since} until the map settled (${usingGoblin() ? "goblin sidecar" : "GOB"})${trafficNote(takeTraffic())}${readNote(takeReadTime())}${stepsNote(takeStepTimes())}`;
  const m = say("sys", text, { keep: false });
  // Tapped: copied, to paste the timing somewhere (handy on a phone).
  m.classList.add("copyable");
  m.title = "Tap to copy";
  m.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      m.textContent = `${text} · copied`;
      setTimeout(() => { m.textContent = text; }, 1500);
    } catch {}
  });
}
// How long the map data's queries were under way (any of them; "reading 2.1 s").
const readNote = (ms) => (ms >= 50 ? ` · reading ${(ms / 1000).toFixed(1)} s` : "");
// The plugins' steps that took a while ("What it's in 3.1 s"), slowest first.
function stepsNote(times) {
  const slow = [...times].filter(([, ms]) => ms >= 300).sort((a, b) => b[1] - a[1]);
  return slow.length ? ` · steps: ${slow.map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)} s`).join(", ")}` : "";
}
// The same for what redraws the map without a message: `since` says from what
// ("from picking the place"); "from page load" times from the page's start.
async function timed(since, work) {
  const fromLoad = since === "from page load";
  const t0 = fromLoad ? 0 : performance.now();
  if (!fromLoad) { takeTraffic(); takeStepTimes(); takeReadTime(); } // (from here on)
  try {
    return await work();
  } finally {
    showElapsed(t0, since);
  }
}
// " · map data: 1.7 MB downloaded in 33 requests, 0.4 MB from cache"
// The session's downloads, by the Developer tools (issue #274).
const showMeter = ({ bytes: b, requests: n }) => { $("#datameter").textContent = b ? `· ${b < 5e4 ? "<0.1" : (b / 1e6).toFixed(1)} MB in ${n} request${n === 1 ? "" : "s"} this session` : ""; };
sessionDownloads(showMeter);

function trafficNote({ bytes, downloaded, requests }) {
  if (!bytes && !downloaded) return "";
  const mb = (b) => (b < 5e4 ? "<0.1 MB" : `${(b / 1e6).toFixed(1)} MB`);
  const cached = Math.max(0, bytes - downloaded);
  const parts = [];
  if (downloaded) parts.push(`${mb(downloaded)} downloaded in ${requests} request${requests === 1 ? "" : "s"}`);
  if (cached) parts.push(`${mb(cached)} from cache`);
  return ` · map data: ${parts.join(", ")}`;
}

async function onSend() {
  const text = $("#input").value.trim();
  if (!text || state.busy) return;
  const fromLoad = timeFromLoad;
  timeFromLoad = false;
  const t0 = fromLoad ? 0 : performance.now();
  takeTraffic(); takeStepTimes(); takeReadTime(); // (from here on)
  // Places picked from the suggestions as it was typed (issue #82).
  const picked = chatSuggest?.takePicked() || [];
  $("#input").value = "";
  say("user", text);
  try {
    // The parser (js/map/core/parse.js) reads the message into actions; applyActions
    // carries them out.
    if (isUndo(text)) return await undo();
    // Starting over: a new map of the same area, with its own chat and
    // session log (the one before stays in your maps, as with "New map").
    if (isStartOver(text)) return newMap();
    // Moving on from a big place's parts, picked (all of a group, unless
    // some were clicked off): those are the area now.
    if (partsOffer?.picking) await partsOffer.commit();
    // "all of them" after "did you mean" buttons: every one.
    const offered = state.offered;
    state.offered = null;
    if (offered && isAllOfThem(text)) {
      offered.box.querySelectorAll("button").forEach((b) => (b.disabled = true));
      return await (offered.items[0].remove ? removeLayer : addConcept)(offered.items, offered.text);
    }
    // Features by name, in the current area ("show the ixpress").
    const lookup = async (name, spec, { maybe = false, kind = false, like } = {}) => {
      // (Its box is enough to know a big place: its outline only to look in.)
      if (!spec || !(await resolveArea({ later: maybe }))) return null;
      // Things that might be a name ("bike lanes"): not looked for in a big
      // place yet to offer its parts, which would read all of it first.
      if (maybe && (await bigToOffer())) {
        logEvent("app", `"${name}": not looked for as a name (a big place to offer parts of first)`);
        return null;
      }
      if (outlinesLoading) await outlinesLoading;
      setBusy(true, `Looking for “${name}” in the area`);
      const area = areaGeometry();
      // From the name index, if it has the name: a block or two, not every tile of the
      // area. Else the tiles, for a name that surely is one: an index built before routes
      // were (#406) hasn't the ixpress. Not for a maybe the index has none of (fromNameIndex).
      if (names) {
        const got = await fromNameIndex(name, () => names.named(name, { bbox: plainBox(state.spec.bbox), area }), { maybe, kind, like, onError: (err) => logEvent("error", `name index: ${err.message}`) });
        namesRead(`“${name}”: ${got.found} features of that name`);
        if (got.layer) return got.layer;
        if (!got.scanTiles) {
          logEvent("app", `"${name}": not looked for in the map's tiles (the name index has none of that name)`);
          return null;
        }
      }
      // (Not, for a maybe, where the area is too big to read whole: "ski areas in British
      // Columbia" once BC is kept whole. Not a name, then; the message reads as a layer.)
      if (maybe && (await sizeOf(state.spec.bbox)).tooBig) {
        logEvent("app", `"${name}": not looked for as a name in the map's tiles (the area is too big to read whole)`);
        return null;
      }
      return findNamed(name, state.spec.bbox, { area, mostly: maybe, kind, like });
    };
    // A place to pin by name, from the name index (#334): else as "show …" looks.
    const lookupPin = names ? async (name, spec) => {
      if (!spec || !(await resolveArea())) return null;
      setBusy(true, `Looking for “${name}” in the area`);
      // Two streets ("pin king and university", #350): where they meet, if they do; else a name.
      const cross = crossingIn(name);
      if (cross?.b) {
        const at = await names.crossings(cross.a, cross.b, { bbox: plainBox(state.spec.bbox), area: areaGeometry(), best: true });
        namesRead(`“${cross.a}” and “${cross.b}”: ${at.length} crossings`);
        if (at.length) return { features: at };
      }
      const fs = await names.named(name, { bbox: plainBox(state.spec.bbox), area: areaGeometry() });
      namesRead(`“${name}”: ${fs.length} places of that name`);
      return fs.length ? { features: fs } : null;
    } : null;
    // Places with a house number, in a box (a town named) or else the area.
    const addresses = async (number, bbox, street) => {
      if (!bbox && !(await resolveArea())) return [];
      setBusy(true, `Looking for number ${number} in the area`);
      const area = bbox ? null : areaGeometry();
      if (names) {
        const fs = await names.addresses(number, street, { bbox: plainBox(bbox || state.spec.bbox), area });
        namesRead(`number ${number} on streets starting “${streetStart(street)}”: ${fs ? `${fs.length} places` : "the area is too big"}`);
        return fs;
      }
      return findAddress(number, bbox || state.spec.bbox, { area });
    };
    setBusy(true, "Working out what to do");
    const before = structuredClone(state.spec);
    const fields = (l) => state.fields.get(l.id) || [];
    const { changes: ch, by, reply, suggestions, pinChoices, filterChoices } = await interpret({ catalog: state.catalog, spec: state.spec, text, lookup, lookupPin, findAddress: addresses, fields, near: map.getCenter().toArray(), picked });
    // One place added to the area: inside it already, or apart from it with
    // something better to add (js/map/core/adjoin.js)?
    const apart = ch.placesChanged ? await checkAdded(before, ch) : null;
    if (JSON.stringify(before) !== JSON.stringify(state.spec)) state.history = [...state.history.slice(-29), { spec: before, text }];
    logEvent("parser", by === "parser" ? JSON.stringify(reply) : `not understood; suggested ${suggestions.map((c) => (c.remove ? `remove ${c.remove}` : c.edit ? `edit ${c.edit}` : c.name)).join(", ") || "nothing"}`);
    if (by === "nobody") {
      reportMiss("not understood", text, suggestions.map((c) => (c.remove ? `remove ${c.name}` : c.edit ? `edit ${c.name}` : c.name)));
      return offerSuggestions(text, suggestions);
    }
    if (ch.missingPlaces.length) {
      reportMiss("place not found", text, ch.missingPlaces);
      ch.notes.push(`couldn't find ${ch.missingPlaces.map((m) => `"${m}"`).join(" or ")}${state.spec.places.length ? "" : ", so the area is the map view; search for a place in the Area box to change it"}`);
    }
    if (ch.notes.length || (!apart && !ch.downtown)) say("sys", ch.notes.length ? ch.notes.map((n) => `• ${n}`).join("\n") : "Nothing to change.");
    if (apart) offerApart(apart, text);
    if (pinChoices.length) offerPins(pinChoices, text);
    if (filterChoices.length) offerFilters(filterChoices, text);
    for (const id of ch.refilter) {
      const l = state.spec.layers.find((x) => x.id === id);
      if (l && state.data.has(id)) refilter(l);
    }
    offerChoices(state.spec.layers.filter((l) => ch.refetch.has(l.id)));
    for (const id of [...state.data.keys()]) if (!state.spec.layers.some((l) => l.id === id)) state.data.delete(id);
    renderPanel();
    renderMap();
    inspectChanged(before);
    // A new area and a new layer at once ("ski areas in chatel"): offers for the layer.
    // "downtown calgary": its downtown offered first (js/map/core/downtown.js); the layers wait for it.
    downtownWanted = ch.downtown;
    if (ch.placesChanged) await refetchAll(ch.refetch, { offerParts: true });
    else if (ch.refetch.size && (await resolveArea({ later: true }))) await fetchLayers([...ch.refetch], { suggest: true, offerParts: true });
    if (downtownWanted) await holdForDowntown([], false); // (nothing to read)
  } catch (err) {
    console.error(err);
    logEvent("error", err.stack || err.message);
    say("sys", `Error: ${err.message}`);
  } finally {
    setBusy(false);
    showElapsed(t0, fromLoad ? "from page load" : "from Enter");
  }
}

// ---------- not understood ----------
// A message the app didn't understand, sent to the Worker to look at later
// (worker/index.js, POST /misses; issue #34): the message, what was offered,
// and the map's places and layers. Gzipped; not from local development.
function reportMiss(kind, text, offered) {
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || !("CompressionStream" in window)) return;
  const miss = { kind, text, offered, places: state.spec.places.map((p) => p.name), layers: state.spec.layers.map((l) => l.conceptName) };
  const body = new Blob([JSON.stringify(miss)]).stream().pipeThrough(new CompressionStream("gzip"));
  new Response(body).arrayBuffer()
    .then((gz) => fetch("/misses", { method: "POST", body: gz, keepalive: true }))
    .catch((err) => logEvent("error", `reporting a miss: ${err.message}`));
}

// Buttons for the catalog concepts the message's words point to.
function offerSuggestions(text, concepts) {
  if (concepts[0]?.remove) return offerRemovals(text, concepts);
  if (concepts[0]?.edit) return offerEdits(concepts);
  say("sys", concepts.length ? "I didn't understand that. Did you mean:" : "I didn't understand that. Try naming what to show (“parks”, “bus routes”), or a change (“make the parks green”).");
  if (!concepts.length) return;
  const box = el("div", { class: "msg sys choicebox" }, el("div", { class: "choices" },
    concepts.map((c) => el("button", { title: formatTags(c.tags, 6), onclick: () => { box.querySelectorAll("button").forEach((b) => (b.disabled = true)); state.offered = null; addConcept([c], text); } }, c.name))));
  postChoices([box]);
  state.offered = { text, items: concepts, box };
}

// A change to a layer not understood ("make the ski lifts darker"): buttons
// that open the layers' settings, to make it there.
function offerEdits(layers) {
  say("sys", "I didn't understand that. You can change a layer in its settings:");
  const box = el("div", { class: "msg sys choicebox" }, el("div", { class: "choices" },
    layers.map((c) => el("button", { onclick: () => { state.editing = c.edit; renderPanel(); } }, `Edit ${c.name}`))));
  postChoices([box]);
}

// A removal not understood: buttons for the map's layers, which remove one.
function offerRemovals(text, layers) {
  say("sys", "I didn't understand that. Remove which layer?");
  const box = el("div", { class: "msg sys choicebox" }, el("div", { class: "choices" },
    layers.map((c) => el("button", { onclick: () => { box.querySelectorAll("button").forEach((b) => (b.disabled = true)); state.offered = null; removeLayer([c], text); } }, `Remove ${c.name}`))));
  postChoices([box]);
  state.offered = { text, items: layers, box };
}

// Removes the layers picked (one button, or "all of them").
async function removeLayer(cs, text) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  const ch = applyActions(state.catalog, state.spec, { area: [], actions: cs.map((c) => ({ op: "remove", layer: c.remove })) }, "");
  state.history = [...state.history.slice(-29), { spec: before, text: `${text} → remove ${cs.map((c) => c.name).join(", ")}` }];
  logEvent("app", `removal picked: ${cs.map((c) => c.remove).join(", ")}`);
  say("sys", ch.notes.map((n) => `• ${n}`).join("\n"));
  renderPanel();
  renderMap();
}

// Adds the concepts picked (one button, or "all of them").
async function addConcept(cs, text) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  const ch = applyActions(state.catalog, state.spec, { area: [], actions: cs.map((c) => ({ op: "add", what: c.name.toLowerCase(), osm: formatTags(c.tags, Infinity), color: "", labels: false, concept: c.id })) }, "");
  state.history = [...state.history.slice(-29), { spec: before, text: `${text} → ${cs.map((c) => c.name).join(", ")}` }];
  logEvent("app", `suggestion picked: ${cs.map((c) => c.name).join(", ")}`);
  say("sys", ch.notes.map((n) => `• ${n}`).join("\n"));
  renderPanel();
  renderMap();
  inspectChanged(before);
  try {
    if (await resolveArea({ later: true })) await fetchLayers([...ch.refetch], { suggest: true, offerParts: true });
  } finally {
    setBusy(false);
  }
}

// ---------- places to show cut things whole (js/map/core/expand.js) ----------
// A layer whose runs or routes the area's outline cuts: the ski areas, or
// neighbouring places, that would show them whole, offered in the chat.
// Hover one (or tick it, on a phone) to see on the map what it adds.
const declined = new Set(); // places offered and turned down, this session
// What's been looked up, this session: each kind of place's cells (see
// findCandidates), and places' admin levels. Another layer in the same area
// needs few lookups or none.
const placeCells = new Map();
const adminLevels = new Map();
async function suggestPlaces(l) {
  if (partsOffer) return; // (a big place's parts first)
  // A layer of places themselves (ski areas): a cut one is offered whole, one is enough.
  const self = selfKind(l);
  const kind = self || offerKind(l);
  const fc = state.data.get(l.id);
  if (!kind || !fc) return;
  const area = self && areaGeometry();
  if (self && !area) return;
  const things = self ? cutAreas(fc, area) : cutThings(fc);
  const min = self ? 1 : MIN_COMPLETED;
  if (things.size < min) return;
  const places = state.spec.places.filter((p) => typeof p !== "string");
  // Where the card will go, under the layer's reply, while the places are looked up.
  const note = el("div", { class: "msg sys muted" }, `Checking whether nearby places would show the ${things.size} ${l.label} that continue past the edge…`);
  $("#log").append(note);
  $("#log").scrollTop = $("#log").scrollHeight;
  try {
    // Routes: the area's neighbours, from the boundary file (js/shared/boundaries.js);
    // else, or when it hasn't got the area's places, the places at the cut
    // routes' points, of the area's admin level, from the tiles.
    let cands = null;
    if (kind === "admin") {
      cands = await neighbourCandidates(places).catch((err) => {
        logEvent("error", `neighbours from the boundary file: ${err.message}`);
        return null;
      });
    }
    if (!cands) {
      let level = null;
      if (kind === "admin") {
        const osm = places[0]?.osm;
        if (!adminLevels.has(osm)) adminLevels.set(osm, adminLevelOf(places[0]));
        level = await adminLevels.get(osm);
        if (!level) return;
      }
      const key = `${kind}:${level}`;
      if (!placeCells.has(key)) placeCells.set(key, placeCache());
      cands = self ? areaCandidates(things, kind) : await findCandidates(things, (p) => containersAt(p, kind, level), { kind, cache: placeCells.get(key) });
    }
    for (const c of cands) c.tooBig = (await sizeOf(mainBox(c), l)).tooBig;
    const o = offers(things, cands, { have: places.map((p) => p.osm), declined: [...declined], min });
    logEvent("app", `${l.id}: ${things.size} cut; places: ${cands.map((c) => c.name).join(", ") || "none"}; offered: ${o.map((c) => `${c.name} (${c.completes.length})`).join(", ") || "none"}`);
    if (o.length && state.spec.layers.includes(l)) offerPlaces(l, things, o, note);
  } catch (err) {
    adminLevels.clear();
    logEvent("error", `places for ${l.id}: ${err.stack || err.message}`);
  } finally {
    note.remove();
  }
}

function offerPlaces(l, things, cands, at) {
  const picked = new Set([cands[0].osm]);
  // (A place inside another ticked one adds nothing: left out.)
  const chosen = () => withoutNested(cands.filter((c) => picked.has(c.osm)));
  const noun = l.label;
  const what = (n) => `${n} ${noun}`;
  const count = el("div", { class: "muted" });
  const addBtn = el("button", { class: "primary" }, "Add");
  const update = () => {
    const n = completedBy(things, chosen()).length;
    count.textContent = picked.size ? `Shows ${what(n)} whole, of ${things.size} cut.` : "Pick a place to add.";
    addBtn.disabled = !picked.size;
    addBtn.textContent = picked.size ? `Add ${chosen().map((c) => c.name).join(" and ")}` : "Add";
    if (isNarrow()) previewPlaces(l, things, chosen());
  };
  const rows = cands.map((c) => el("label", {
    class: "place-offer",
    onmouseenter: () => live() && previewPlaces(l, things, [c]),
    onmouseleave: () => live() && previewPlaces(l, things, chosen()),
  },
  el("input", { type: "checkbox", checked: picked.has(c.osm), onchange: (e) => { e.target.checked ? picked.add(c.osm) : picked.delete(c.osm); update(); previewPlaces(l, things, chosen()); } }),
  el("span", {}, el("strong", {}, c.name), placesOfKind(c.kind) ? ` (${placesOfKind(c.kind).label})` : "", `: shows ${what(c.completes.length)} whole`)));
  const live = () => !box.classList.contains("retired") && !box.classList.contains("done");
  const box = el("div", { class: "msg sys choicebox", onmouseenter: () => live() && previewPlaces(l, things, chosen()), onmouseleave: () => previewPlaces(null) },
    `${things.size} ${noun} continue past the area's edge. Add ${cands.length > 1 ? "places" : "a place"} to show them whole?`,
    rows, count,
    el("div", { class: "choices" }, addBtn, el("button", { onclick: () => done("No thanks.", () => cands.forEach((c) => declined.add(c.osm))) }, "No thanks")));
  const done = (note, then) => {
    box.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    box.classList.add("done");
    previewPlaces(null);
    box.append(el("div", { class: "muted" }, note));
    then();
  };
  addBtn.onclick = () => done(`Adding ${chosen().map((c) => c.name).join(" and ")}…`, () => addPlaces(chosen()));
  update();
  postChoices([box], { at });
}

// ---------- a big place's parts (js/map/core/parts.js, issue #4) ----------
// A place that's a lot of map data (Toronto: 77 MB, read for every layer)
// offers its parts before any layer reads it: a button for each set of parts
// (former cities, wards), or for each compass sector where its only sets are
// long (Chicago's 79 community areas). A button opens the parts on the map,
// to click; "All of X" reads it whole and isn't asked again (in this browser).
let partsOffer = null; // { place, box, picking, toggle(osm), commit(), hold(ids, suggest), release() }
// A new card in place of an open one: what was picked there is mapped;
// nothing picked, the layers waiting for it wait for the new one instead.
function handOver(held) {
  if (!partsOffer || partsOffer.commit()) return;
  Object.assign(held, heldWith(partsOffer.release(), held.ids, held.suggest));
}
let downtownWanted = false; // the message asked for the area's downtown (issue #88)
const partsAsked = new Set(); // places offered this session
const KEPT_WHOLE = "chat-map:kept-whole";
const keptWhole = () => { try { return JSON.parse(localStorage.getItem(KEPT_WHOLE)) || []; } catch { return []; } };
const keepWhole = (place) => { try { localStorage.setItem(KEPT_WHOLE, JSON.stringify([...new Set([...keptWhole(), place.osm])])); } catch {} };

// Whether a place in the area is big and not yet offered its parts.
async function bigToOffer() {
  for (const p of state.spec.places) {
    if (!/^r\d+$/.test(p.osm || "") || !p.bbox || partsAsked.has(p.osm) || keptWhole().includes(p.osm)) continue;
    try { if (isBig(await bytesFor(mainBox(p)))) return true; } catch {}
  }
  return false;
}

// The first big place in the area with parts to offer: offered, and the
// layers held (true). Else false: read them. (Not for layers all light to read
// there, js/map/core/data.js isLight: hospitals in Ontario.)
async function holdForParts(ids, suggest) {
  const layers = ids.map((id) => state.spec.layers.find((l) => l.id === id)).filter(Boolean);
  for (const p of state.spec.places) {
    if (!/^r\d+$/.test(p.osm || "") || !p.bbox || partsAsked.has(p.osm) || keptWhole().includes(p.osm)) continue;
    let bytes = 0;
    // (Its bytes and the layers' plans, if it's big, in one round trip.)
    try { await primeSize(mainBox(p), layers, BIG_BYTES); } catch (err) { logEvent("error", `size of ${p.osm}: ${err.message}`); }
    try { bytes = await bytesFor(mainBox(p)); } catch (err) { logEvent("error", `size of ${p.osm}: ${err.message}`); }
    if (!isBig(bytes)) continue;
    let light = false;
    try { light = layers.length > 0 && (await Promise.all(layers.map((l) => isLight(mainBox(p), l)))).every(Boolean); } catch (err) { logEvent("error", `light in ${p.osm}: ${err.message}`); }
    if (light) { logEvent("app", `${p.name}: ${Math.round(bytes / 1e6)} MB, big, but light for ${layers.map((l) => l.id).join(", ")}`); continue; }
    partsAsked.add(p.osm);
    setBusy(true, `${p.name} is big`, { detail: "looking for its parts…" });
    let offer = null;
    try { offer = await offerFor(p.osm, { bytesFor }); } catch (err) { logEvent("error", `parts of ${p.osm}: ${err.stack || err.message}`); }
    logEvent("app", `${p.name}: ${Math.round(bytes / 1e6)} MB, big; sets: ${offer ? offer.choices.map((c) => c.label).join(", ") : "none"}`);
    if (!offer) continue;
    let reads = null;
    try { reads = await readsFor(mainBox(p), layers); } catch (err) { logEvent("error", `reads in ${p.osm}: ${err.message}`); }
    offerParts(p, { bytes, reads }, offer, { ids, suggest });
    return true;
  }
  return false;
}

// Shown at once; the choices' names and outlines come in as they're read (`ready`).
function offerParts(place, { bytes, reads }, { choices, ready }, held) {
  handOver(held);
  // (What the layers waiting read, where that's known (#983), not all of the place's.)
  const size = reads === null ? `about ${Math.round(bytes / 1e6)} MB of map data, read for every layer` : `mapping this reads about ${Math.round(reads / 1e6)} MB of map data`;
  const box = el("div", { class: "msg sys choicebox parts-offer" });
  let parts = null; // the parts on the map, once a choice is opened
  const picked = new Set();
  const offer = { place, box, picking: false };
  let loading = true;
  let hovered = null;
  const live = () => partsOffer === offer;
  // Ends the offer; `then` reads what was chosen.
  const finish = (note, then) => {
    if (!live()) return;
    partsOffer = null;
    box.classList.add("done");
    box.querySelectorAll("button").forEach((b) => (b.disabled = true));
    drawParts(null);
    if (note) box.append(el("div", { class: "muted" }, note));
    then?.();
  };
  const whole = () => finish(`Mapping all of ${place.name}.`, () => { keepWhole(place); readHeld(held); });
  const wholeBtn = () => el("button", { onclick: whole }, `All of ${place.name}`);
  const menu = () => {
    offer.picking = false;
    parts = null;
    picked.clear();
    drawParts(null);
    box.replaceChildren(
      `${place.name} is big: ${size}. Map all of it, or pick parts?`,
      // (A boundary file with the parts summed up has names to show at once.)
      loading && !choices.some((c) => c.sample.length) ? el("div", { class: "muted" }, "Reading its parts…") : "",
      el("div", { class: "choices parts-sets" },
        ...choices.map((c) => el("button", {
          onclick: () => open(c),
          onmouseenter: () => {
            hovered = c;
            if (!live() || offer.picking) return;
            if (c.parts) return drawParts(c.parts, new Set(), { faint: true });
            // Till the outlines come: a dot at each part, named (from the boundary file's summary).
            if (c.summary) drawParts(c.summary.map((p) => ({ osm: p.osm, name: p.name, geometry: { type: "Point", coordinates: p.centre } })));
            // Outlines read on the way (small sets are read already, or nearly).
            if (c.ids && c.ids.length <= 60) loadChoice(c).then((ps) => hovered === c && live() && !offer.picking && drawParts(ps, new Set(), { faint: true }), () => {});
          },
          onmouseleave: () => { hovered = null; live() && !offer.picking && drawParts(null); },
        }, el("strong", {}, c.label), c.sample.length ? el("span", { class: "muted" }, ` ${c.sample.join(", ")}${(c.parts || c.ids || []).length > c.sample.length ? "…" : ""}`) : "")),
        wholeBtn()));
  };
  const open = async (c) => {
    if (!live()) return;
    // Downtown: its own card, to make it bigger or smaller.
    if (c.downtown) {
      setBusy(true, `Finding downtown ${place.name}`);
      let dt = null;
      try { dt = await downtownOf(place.osm); } catch (err) { logEvent("error", `downtown of ${place.osm}: ${err.stack || err.message}`); } finally { setBusy(false); }
      if (!dt || !live()) return;
      finish(null);
      return offerDowntown(place, dt, held);
    }
    if (!c.parts) {
      setBusy(true, `Reading ${c.label}`, { detail: "their outlines…" });
      try {
        await (c.loading || ready); // (a listed set's are being read already)
        c.parts ||= await loadChoice(c);
      } finally { setBusy(false); }
      if (!live()) return;
    }
    parts = c.parts;
    offer.picking = true;
    // All of them, unless some are clicked off (or "Let me pick"); moving on maps these.
    picked.clear();
    parts.forEach((x) => picked.add(x.osm));
    const go = el("button", { class: "primary", onclick: () => offer.commit() });
    const all = el("button", { onclick: () => { const every = picked.size === parts.length; picked.clear(); if (!every) parts.forEach((x) => picked.add(x.osm)); update(); } });
    const list = el("div", { class: "muted" });
    const update = () => {
      const names = parts.filter((x) => picked.has(x.osm)).map((x) => x.name);
      list.textContent = !names.length ? `Click ${parts.length === 1 ? "it" : "them"} on the map to pick.`
        : picked.size === parts.length ? `All ${parts.length === 2 ? "both" : parts.length} picked: click any on the map to leave it out.`
        : `Picked: ${names.join(", ")}.`;
      go.disabled = !names.length;
      go.textContent = names.length === 1 ? `Map ${names[0]}` : names.length ? `Map these ${names.length}` : "Map them";
      all.textContent = picked.size === parts.length ? "Let me pick" : `Pick all ${parts.length}`;
      drawParts(parts, picked);
    };
    offer.toggle = (osm) => { picked.has(osm) ? picked.delete(osm) : picked.add(osm); update(); };
    box.replaceChildren(`${place.name}, ${c.label.replace(/^All /, "all ")}`, list,
      el("div", { class: "choices" }, go, all, el("button", { onclick: menu }, "Back"), wholeBtn()));
    update();
    // The parts in view: the whole set's box.
    const b = parts.reduce((a, x) => [Math.min(a[0], x.bbox[0]), Math.min(a[1], x.bbox[1]), Math.max(a[2], x.bbox[2]), Math.max(a[3], x.bbox[3])], [Infinity, Infinity, -Infinity, -Infinity]);
    fitArea(b);
  };
  offer.toggle = () => {};
  // Picked parts mapped in the place's stead (null: none picked).
  offer.commit = () => {
    const ps = offer.picking ? parts.filter((x) => picked.has(x.osm)) : [];
    if (!ps.length) return null;
    let done;
    finish(`Mapping ${ps.map((x) => x.name).join(", ")}…`, () => { done = mapParts(place, ps, held); });
    return done;
  };
  // More layers asked for meanwhile: they wait for the choice too.
  offer.hold = (ids, suggest) => {
    Object.assign(held, heldWith(held, ids, suggest));
    say("sys", `• waiting for a choice of ${place.name}'s parts (above) before reading the map data`, { keep: false });
  };
  // Closed without an answer (the map moved on, or another card): the
  // layers waiting, for whoever reads them next; and the place may ask
  // again when it's back (Toronto, Seattle, Toronto).
  offer.release = () => (finish(null), partsAsked.delete(place.osm), held);
  partsOffer = offer;
  menu();
  postChoices([box]);
  ready.catch((err) => logEvent("error", `parts of ${place.osm}: ${err.stack || err.message}`)).finally(() => {
    loading = false;
    if (live() && !offer.picking) menu();
  });
}

// ---------- downtown (issue #88) ----------
// "downtown calgary": the area's city's downtown offered (js/map/core/downtown.js),
// and the layers held for it (true). False: no place in the boundary file.
async function holdForDowntown(ids, suggest) {
  downtownWanted = false;
  const p = state.spec.places.find((x) => /^r\d+$/.test(x?.osm || ""));
  if (!p) {
    say("sys", "• downtown: pick a city first (“downtown calgary”)", { keep: false });
    return false;
  }
  setBusy(true, `Finding downtown ${p.name}`);
  let dt = null;
  try { dt = await downtownOf(p.osm); } catch (err) { logEvent("error", `downtown of ${p.osm}: ${err.stack || err.message}`); }
  logEvent("app", `downtown ${p.name}: ${dt ? (dt.parts ? `${dt.n} of ${dt.parts.length} ${dt.kind} parts` : `circle ${dt.circle.km} km`) : "not in the boundary file"}`);
  if (!dt) {
    say("sys", `• couldn't find downtown ${p.name}`, { keep: false });
    return false;
  }
  partsAsked.add(p.osm); // (no big-place offer on top)
  offerDowntown(p, dt, { ids, suggest });
  return true;
}

// The downtown card: its parts (or circle) drawn and picked, Smaller and
// Bigger, the parts clickable on the map. As with a big place's parts,
// moving on maps what's picked, and layers asked for meanwhile wait.
function offerDowntown(place, dt, held) {
  handOver(held);
  const box = el("div", { class: "msg sys choicebox parts-offer downtown-offer" });
  const offer = { place, box, picking: true };
  const live = () => partsOffer === offer;
  const name = `Downtown ${place.name}`;
  let km = dt.circle?.km;
  // Parts: the nearest first; `picked` the downtown, `shown` drawn (clickable).
  const order = dt.parts || [];
  const picked = new Set(order.slice(0, dt.n).map((p) => p.osm));
  const outlines = new Map(); // osm → part with its outline
  // Drawn, to click: the picked parts and the nearest others by distance
  // (an oversized one too, Chicago's Near West Side, though Bigger leaves it
  // till last); only ever more, so a part clicked off doesn't take the
  // farthest drawn one with it.
  const byDist = [...order].sort((a, b) => kmBetween(dt.middle, a.centre) - kmBetween(dt.middle, b.centre));
  let shownMax = 0;
  const shown = () => {
    shownMax = Math.min(byDist.length, Math.max(shownMax, ...byDist.map((p, i) => (picked.has(p.osm) ? i + 7 : 0))));
    return byDist.filter((p, i) => i < shownMax || picked.has(p.osm));
  };
  const ensure = async () => {
    const want = shown().filter((p) => !outlines.has(p.osm)).map((p) => p.osm);
    if (!want.length) return;
    for (const x of await readParts(want)) outlines.set(x.osm, x);
  };
  const finish = (note, then) => {
    if (!live()) return;
    partsOffer = null;
    box.classList.add("done");
    box.querySelectorAll("button").forEach((b) => (b.disabled = true));
    drawParts(null);
    if (note) box.append(el("div", { class: "muted" }, note));
    then?.();
  };
  const circle = () => circlePart(dt.place, { lon: dt.circle.lon, lat: dt.circle.lat, km });
  const chosen = () => (dt.parts ? order.filter((p) => picked.has(p.osm)) : []);
  const text = el("div", {});
  const go = el("button", { class: "primary", onclick: () => offer.commit() }, "Map downtown");
  const smaller = el("button", { onclick: () => resize(false) }, "Smaller");
  const bigger = el("button", { onclick: () => resize(true) }, "Bigger");
  const draw = () => {
    if (!live()) return;
    if (!dt.parts) {
      text.textContent = `${name}: ${km} km round the centre.`;
      smaller.disabled = km <= MIN_KM;
      bigger.disabled = km >= MAX_KM;
      return drawParts([circle()], new Set([`${place.osm}:downtown`]));
    }
    const ps = chosen();
    // (A part the city names as its downtown, said so while it's all of it.)
    const own = dt.named && ps.length === 1 && ps[0].osm === dt.named.osm ? `, as ${place.name} names it in OpenStreetMap` : "";
    text.textContent = `${name}: ${countOf(ps.length, dt.kind)}${ps.length ? ` (${ps.slice(0, 4).map((p) => p.name).join(", ")}${ps.length > 4 ? "…" : ""}${own})` : ""}. Click parts on the map to add or leave out.`;
    go.disabled = !ps.length;
    smaller.disabled = ps.length <= 1;
    bigger.disabled = ps.length >= order.length;
    // Outlines where read; dots (from the summary) till then.
    drawParts(shown().map((p) => outlines.get(p.osm) || { osm: p.osm, name: p.name, geometry: { type: "Point", coordinates: p.centre } }), picked);
  };
  const refresh = () => { draw(); ensure().then(draw, (err) => logEvent("error", `downtown parts: ${err.message}`)); };
  // Bigger: the nearest part not picked, no bigger than the downtown so far
  // (else the nearest); smaller: the farthest picked.
  const resize = (up) => {
    if (!dt.parts) { km = resized(km, up); return draw(); }
    if (up) {
      const area = chosen().reduce((a, p) => a + (p.size || 0), 0);
      const next = order.find((p) => !picked.has(p.osm) && (p.size || 0) <= area) || order.find((p) => !picked.has(p.osm));
      if (next) picked.add(next.osm);
    }
    else if (picked.size > 1) picked.delete(order.findLast((p) => picked.has(p.osm)).osm);
    refresh();
  };
  offer.toggle = (osm) => {
    if (!dt.parts || !order.some((p) => p.osm === osm)) return;
    picked.has(osm) ? picked.delete(osm) : picked.add(osm);
    refresh();
  };
  offer.commit = () => {
    if (!live()) return null;
    let done;
    if (!dt.parts) {
      const part = circle();
      finish(`Mapping ${name} (${km} km round the centre)…`, () => { done = mapParts(place, [part], held); });
      return done;
    }
    const ids = chosen().map((p) => p.osm);
    if (!ids.length) return null;
    finish(`Mapping ${chosen().map((p) => p.name).join(", ")}…`, () => {
      done = (async () => {
        await ensure();
        const missing = ids.filter((id) => !outlines.has(id));
        if (missing.length) for (const x of await readParts(missing)) outlines.set(x.osm, x);
        const parts = ids.map((id) => outlines.get(id)).filter(Boolean);
        if (parts.length) await mapParts(place, parts, held);
        else readHeld(held);
      })();
    });
    return done;
  };
  offer.hold = (ids, suggest) => {
    Object.assign(held, heldWith(held, ids, suggest));
    say("sys", `• waiting for a choice of ${name} (above) before reading the map data`, { keep: false });
  };
  offer.release = () => (finish(null), partsAsked.delete(place.osm), held);
  const whole = el("button", { onclick: () => finish(`Mapping all of ${place.name}.`, () => readHeld(held)) }, `All of ${place.name}`);
  box.append(text, el("div", { class: "choices" }, go, smaller, bigger, whole));
  partsOffer = offer;
  postChoices([box]);
  refresh();
  // The downtown in view, with room round it.
  const ring = dt.parts ? order.slice(0, Math.max(dt.n, 1) + 6).map((p) => p.centre) : circle().geometry.type === "Polygon" ? circle().geometry.coordinates[0] : circle().geometry.coordinates.flat(2);
  const b = ring.reduce((a, [x, y]) => [Math.min(a[0], x), Math.min(a[1], y), Math.max(a[2], x), Math.max(a[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const pad = Math.max(b[2] - b[0], b[3] - b[1]) * 0.3 + 0.005;
  fitArea([b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]);
}

// The layers held for the offer, read now (once the app is free).
async function readHeld({ ids, suggest }) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  try {
    if (await resolveArea({ later: true })) await fetchLayers(ids.filter((id) => state.spec.layers.some((l) => l.id === id)), { suggest });
  } finally {
    setBusy(false);
  }
}

// On the map: the parts, picked ones filled, with their names. null: none.
// `faint`: a preview (hovering a choice).
function drawParts(parts, picked = new Set(), { faint = false } = {}) {
  const ids = ["parts:fill", "parts:line", "parts:dot", "parts:label"];
  if (!parts) {
    for (const id of ids) if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource("parts")) map.removeSource("parts");
    return;
  }
  const data = { type: "FeatureCollection", features: parts.map((x) => ({ type: "Feature", properties: { osm: x.osm, name: x.name, picked: picked.has(x.osm) }, geometry: x.geometry })) };
  if (map.getSource("parts")) map.getSource("parts").setData(data);
  else map.addSource("parts", { type: "geojson", data });
  if (!map.getLayer("parts:fill")) {
    map.addLayer({ id: "parts:fill", type: "fill", source: "parts", paint: { "fill-color": "#2563eb", "fill-opacity": ["case", ["get", "picked"], 0.35, 0.05] } });
    map.addLayer({ id: "parts:line", type: "line", source: "parts", paint: { "line-color": "#1e3a8a", "line-width": ["case", ["get", "picked"], 2.5, 1] } });
    map.addLayer({ id: "parts:dot", type: "circle", source: "parts", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 4, "circle-color": "#2563eb", "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
    map.addLayer({ id: "parts:label", type: "symbol", source: "parts", layout: { "text-field": ["get", "name"], "text-font": LABEL_FONT, "text-size": 11, "text-max-width": 7, "text-variable-anchor": ["center", "top"], "text-radial-offset": 0.8 }, paint: { "text-color": "#1e3a8a", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
  }
  map.setLayoutProperty("parts:label", "visibility", faint ? "none" : "visible");
}

// The place's parts in its stead: undo-able, like any change from the chat.
async function mapParts(place, parts, held) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  for (const x of parts) state.outlines.set(x.osm, x.geometry);
  // (The rest of the place: how to draw it again, kept with the map.)
  const places = state.spec.places.flatMap((p) => (p.osm === place.osm ? parts.map((x) => ({ osm: x.osm, name: x.name, context: place.name, bbox: x.bbox, ...(x.rest ? { rest: x.rest } : {}), ...(x.circle ? { circle: x.circle } : {}) })) : [p]));
  state.history = [...state.history.slice(-29), { spec: before, text: `map ${parts.map((x) => x.name).join(", ")}` }];
  say("sys", `• area → ${places.map((p) => p.name).join(", ")}`);
  logEvent("app", `parts of ${place.name} picked: ${parts.map((x) => x.osm).join(", ")}`);
  await setPlaces(places);
  // (Offers to show cut things whole, for the layers just asked for.)
  if (held.suggest) for (const l of state.spec.layers) if ((held.suggest === true || held.suggest.has?.(l.id)) && state.data.has(l.id)) suggestPlaces(l);
}

// ---------- a place added apart from the area (issue #31) ----------
// The message added one place to the area (before → now). Inside the area:
// nothing to add, said so. Apart, with a place next to the area that holds
// it or a place holding both: the area stays for now, and the choices are
// returned to offer ({ added, places, bridge, container }). Else (touching,
// or nothing better): added, as asked.
async function checkAdded(before, ch) {
  const old = before.places, now = state.spec.places;
  if (!old.length || now.length !== old.length + 1 || [...old, ...now].some((p) => typeof p !== "object")) return null;
  const added = now.find((p) => !old.some((o) => o.osm === p.osm));
  if (!added || !old.every((o) => now.some((p) => p.osm === o.osm))) return null;
  setBusy(true, `Checking where ${added.name} is`);
  const at = await placement(added, old).catch((err) => {
    logEvent("error", `placement of ${added.osm}: ${err.message}`);
    return null;
  });
  logEvent("app", `added ${added.name}: ${at ? `${at.where}${at.bridge ? `; next to the area, holding it: ${at.bridge.name}` : ""}${at.container ? `; holding both: ${at.container.name}` : ""}` : "not in the boundary file"}`);
  if (!at || at.where === "touching" || (at.where === "apart" && !at.bridge && !at.container)) return null;
  state.spec.places = old;
  state.spec.bbox = before.bbox;
  ch.placesChanged = false;
  const i = ch.notes.findIndex((n) => n.startsWith("area → "));
  if (i >= 0) ch.notes.splice(i, 1);
  if (at.where === "inside") {
    ch.notes.push(`${added.name} is in the area already`);
    return null;
  }
  return { added: { ...added, geometry: at.geometry }, places: old, bridge: at.bridge, container: at.container };
}

function offerApart({ added, places, bridge, container }, text) {
  const area = places.map((p) => p.name).join(" and ");
  const place = (c) => ({ osm: c.osm, name: c.name, context: "", bbox: c.bbox });
  const { geometry, ...own } = added;
  const choices = [
    bridge && [`Add ${bridge.name}`, [...places, place(bridge)], bridge],
    container && [`Use ${container.name}`, [place(container)], container],
    [`Add ${added.name} on its own`, [...places, own], added],
  ].filter(Boolean);
  const why = [bridge && `${bridge.name}, next to ${area}, has it in it.`, container && `${container.name} has both in it.`].filter(Boolean).join(" ");
  const live = () => !box.classList.contains("done");
  const box = el("div", { class: "msg sys choicebox" }, `${added.name} isn't next to ${area}. ${why}`,
    el("div", { class: "choices" }, choices.map(([label, next, shown]) => el("button", {
      // Hovered: its outline on the map, dashed.
      onmouseenter: () => live() && previewOutlines([shown.geometry]),
      onmouseleave: () => previewOutlines([]),
      onclick: () => {
        box.querySelectorAll("button").forEach((b) => (b.disabled = true));
        box.classList.add("done");
        previewOutlines([]);
        useArea(next, [shown], text);
      },
    }, label))));
  postChoices([box]);
  // The area and every choice in view, for the previews.
  fitArea(unionBox([...places.map(mainBox), ...choices.map(([, , c]) => mainBox(c))]));
}

// Outlines on the map, dashed, as for the places offered for cut layers
// (previewPlaces); none: cleared.
function previewOutlines(geometries) {
  if (!geometries.length) {
    if (map.getLayer("expand:outline")) map.removeLayer("expand:outline");
    if (map.getSource("expand:outline")) map.removeSource("expand:outline");
    return;
  }
  const data = { type: "FeatureCollection", features: geometries.map((geometry) => ({ type: "Feature", properties: {}, geometry })) };
  if (map.getSource("expand:outline")) map.getSource("expand:outline").setData(data);
  else map.addSource("expand:outline", { type: "geojson", data });
  if (!map.getLayer("expand:outline")) map.addLayer({ id: "expand:outline", type: "line", source: "expand:outline", paint: { "line-color": "#374151", "line-width": 2, "line-dasharray": [3, 2] } });
}

// Set the area, undo-ably; `known`: places whose outlines are in hand.
async function useArea(places, known, text) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  for (const c of known) state.outlines.set(c.osm, c.geometry);
  state.history = [...state.history.slice(-29), { spec: before, text }];
  say("sys", `• area → ${places.map((p) => p.name).join(", ")}`);
  await setPlaces(places);
}

// Undo-able, like any change from the chat; the outlines are known already.
async function addPlaces(cands) {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const before = structuredClone(state.spec);
  for (const c of cands) state.outlines.set(c.osm, c.geometry);
  const places = [...state.spec.places, ...cands.map((c) => ({ osm: c.osm, name: c.name, context: placesOfKind(c.kind)?.label || "", bbox: c.bbox }))];
  state.history = [...state.history.slice(-29), { spec: before, text: `add ${cands.map((c) => c.name).join(", ")}` }];
  say("sys", `• area → ${places.map((p) => p.name).join(", ")}`);
  await setPlaces(places);
}

// On the map: the places' outlines, dashed, and what they'd show whole, over
// the dimming outside the area. null: none.
function previewPlaces(l, things, cands = []) {
  const ids = ["expand:outline", "expand:things"];
  if (!l || !cands.length) {
    for (const id of ids) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of ids) if (map.getSource(id)) map.removeSource(id);
    return;
  }
  const keys = new Set(completedBy(things, cands));
  const outline = { type: "FeatureCollection", features: cands.map((c) => ({ type: "Feature", properties: {}, geometry: c.geometry })) };
  const whole = { type: "FeatureCollection", features: [...things].filter(([k]) => keys.has(k)).flatMap(([, t]) => t.features) };
  for (const [id, data] of [["expand:outline", outline], ["expand:things", whole]]) {
    if (map.getSource(id)) map.getSource(id).setData(data);
    else map.addSource(id, { type: "geojson", data });
  }
  const color = drawColor(l.style);
  if (!map.getLayer("expand:outline")) map.addLayer({ id: "expand:outline", type: "line", source: "expand:outline", paint: { "line-color": "#374151", "line-width": 2, "line-dasharray": [3, 2] } });
  if (!map.getLayer("expand:things")) map.addLayer({ id: "expand:things", type: "line", source: "expand:things", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": color, "line-width": byZoom((f) => l.style.width * f + 1) } });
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
      if (await resolveArea({ later: true })) await fetchLayers([l.id]);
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
// Not saved with the chat; the layer editor (✎ on the legend) keeps them.
function offerChoices(layers) {
  const boxes = [];
  for (const l of layers.filter(isUnsure)) {
    const box = el("div", { class: "msg sys choicebox" }, `${l.id} "${l.label}": use instead?`, choicesFor(l));
    box.addEventListener("click", (e) => {
      if (e.target.tagName === "BUTTON") box.querySelectorAll("button").forEach((b) => (b.disabled = true));
    });
    boxes.push(box);
  }
  if (boxes.length) postChoices(boxes);
}

// ---------- layers: the legend and its editor ----------
// A swatch for a layer, as on the legend: its colour and what it draws.
const swatchKind = (l) => { const fc = state.data.get(l.id); return layerKind(fc, dottedAt(markerSource(fc, l.style), map.getZoom())) || "area"; };
function swatch(l) {
  const span = el("span", { class: "swatch" });
  span.innerHTML = `<svg viewBox="0 0 18 18" width="18" height="18">${swatchSVG(swatchKind(l), l.style, swatchColors(l.style, state.data.get(l.id), state.fields.get(l.id)))}</svg>`;
  return span;
}

function renderPanel() {
  saver.schedule();
  const spec = state.spec;
  if (state.editing && !spec.layers.some((l) => l.id === state.editing)) state.editing = null;
  renderArea();
  renderLegend();
  renderEditor();
  renderSide();
  refreshSheet();
  $("#examples").hidden = state.busy || !mapIsEmpty();
  if (!mapIsEmpty()) $("#log .recent-maps")?.remove(); // (a throwaway no more)
  $("#specjson").value = JSON.stringify(spec, null, 1);
}

function deleteLayer(l) {
  const i = state.spec.layers.indexOf(l);
  if (i < 0) return;
  state.spec.layers.splice(i, 1);
  state.data.delete(l.id);
  if (state.editing === l.id) state.editing = null;
  renderPanel();
  renderMap();
}

const editLayer = (id) => { state.editing = state.editing === id ? null : id; renderPanel(); };

// The layer's editor (Edit look… in its ⋯ on the legend, or Edit look in its panel), beside the legend: what it is and how it looks.
function renderEditor() {
  const box = $("#layeredit");
  const i = state.spec.layers.findIndex((l) => l.id === state.editing);
  if (i < 0) { box.hidden = true; box.replaceChildren(); return; }
  const l = state.spec.layers[i];
  // Don't rebuild under the user's cursor while they type in it.
  if (!box.hidden && box.dataset.layer === l.id && box.contains(document.activeElement) && document.activeElement.matches("input[type=text], input:not([type]), input[type=number]")) return;
  box.dataset.layer = l.id;
  box.replaceChildren(
    el("div", { class: "pop-head" },
      swatch(l),
      el("strong", { class: "name" }, l.label),
      el("button", { class: "icon", title: "close (Esc)", onclick: () => editLayer(null) }, "✕")),
    layerDetails(l, i),
  );
  box.hidden = false;
  placeEditor();
}

// Beside the legend where there's room; docked at the bottom on narrow screens (CSS).
function placeEditor() {
  const box = $("#layeredit");
  if (box.hidden) return;
  const stage = $("#stage").getBoundingClientRect();
  const leg = $("#legend").getBoundingClientRect();
  const wide = !isNarrow() && stage.width - (leg.right - stage.left) > 330;
  box.classList.toggle("docked", !wide);
  box.style.left = wide ? `${leg.right - stage.left + 8}px` : "";
  box.style.top = wide ? `${leg.top - stage.top}px` : "";
}
addEventListener("resize", placeEditor);
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.editing && !tagPopup.isOpen()) editLayer(null);
});
addEventListener("pointerdown", (e) => {
  if (!state.editing) return;
  if (e.target.closest("#layeredit, #legendrows, #sideedit, #layermenu, .choicebox")) return;
  // After this click is handled, so once the button is let go: rebuilding the
  // panels between press and release swallows the click (the map's, on a
  // feature, to show its popup; a button's in the layer's panel, rebuilt
  // under the pointer).
  const done = new AbortController();
  const close = () => { done.abort(); setTimeout(() => state.editing && editLayer(null), 0); };
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, close, { signal: done.signal });
});

// Options for fields, under an <optgroup> per topic (field.group) in the order
// they come; those without one first.
function groupedOptions(fields, option) {
  const groups = new Map();
  for (const f of fields) {
    if (!groups.has(f.group || "")) groups.set(f.group || "", []);
    groups.get(f.group || "").push(f);
  }
  return [...groups].sort(([a], [b]) => (a ? 1 : 0) - (b ? 1 : 0)).flatMap(([g, fs]) => (g ? [el("optgroup", { label: g }, fs.map(option))] : fs.map(option)));
}

function layerDetails(l, i) {
  const spec = state.spec;
  const upd = (fn) => (e) => { fn(e); renderMap(); renderPanel(); };
  const move = (d) => () => { spec.layers.splice(i + d, 0, spec.layers.splice(i, 1)[0]); renderPanel(); renderMap(); };
  const conceptSel = el("select", {
    title: "What this layer shows (an OSM concept)",
    onchange: async (e) => {
      setConcept(state.catalog, l, e.target.value);
      renderPanel();
      await fetchLayers([l.id]);
      setBusy(false);
    },
  }, [...new Set([l.conceptId, ...(l.candidates || [])])].filter(Boolean)
    .map((id) => el("option", { value: id, selected: id === l.conceptId }, state.catalog.byId.get(id)?.name || id)));
  if (!l.conceptId) conceptSel.prepend(el("option", { selected: true, value: "" }, l.conceptName || "Custom tags"));
  // A plugin's layer (js/map/plugins/: features) isn't an OSM concept.
  if (l.source) Object.assign(conceptSel, { disabled: true, title: `What this layer shows: ${describeQuery(l)}` });
  // `off`: a style that can't be on at the same time.
  const check = (label, key, title, off) => el("label", { title }, el("input", { type: "checkbox", checked: !!l.style[key], onchange: upd((e) => { l.style[key] = e.target.checked; if (off && e.target.checked) l.style[off] = false; }) }), ` ${label}`);
  const heading = (t) => el("div", { class: "ed-h" }, t);
  const fc = state.data.get(l.id);
  const backdrop = backdropAreas(fc);
  const areas = !backdrop && (fc?.features || []).some((f) => /Polygon/.test(f.geometry?.type || ""));
  // The styles seldom wanted, folded away (open when one is on).
  const rare = [
    check("dashed", "dash"),
    areas ? el("label", { title: "draw the areas' outlines (with neither fill nor border, only their labels show)" }, el("input", { type: "checkbox", checked: l.style.outline !== false, onchange: upd((e) => { l.style.outline = e.target.checked; }) }), " border") : null,
    areas ? check("shaded", "shade", "fill the areas strongly, under the other layers: for areas coloured by a figure (a choropleth)") : null,
    check("arrows", "arrows", "arrows the way each line goes, where OpenStreetMap says: lifts up, ski runs down, rivers downstream, one-way streets"),
  ].filter(Boolean);
  const rareOn = l.style.dash || (areas && l.style.outline === false) || (areas && l.style.shade) || l.style.arrows;
  // Its filters are in its panel (#171): here, only what they are.
  const filterable = filterFields(l).length > 0;
  const toFilters = el("button", { class: "linkish", onclick: () => showFilters(l.id) }, "in the sidebar →");
  return el("div", { class: "layer-details" },
    heading("What"),
    el("div", { class: "row" },
      el("input", { class: "lbl", value: l.label, title: "name on the legend", onchange: (e) => { l.label = e.target.value; renderPanel(); } }),
      el("label", { class: "colour", title: "colour" }, el("input", { type: "color", value: l.style.color, onchange: upd((e) => Object.assign(l.style, { color: e.target.value, routeColors: false, colorBy: "" })) }))),
    el("div", { class: "row" }, conceptSel),
    // A plugin source's options (census: tracts or dissemination areas).
    ...sourceChoices(l).map((c) => el("div", { class: "row" }, el("span", {}, c.label),
      el("select", { onchange: async (e) => { const old = l.source; l.source = { ...l.source, [c.key]: e.target.value }; restyleForSource(l, old); renderPanel(); await fetchLayers([l.id]); setBusy(false); } },
        c.choices.map((o) => el("option", { value: o.value, selected: String(l.source[c.key]) === String(o.value) }, o.label))))),
    isUnsure(l)
      ? el("div", { class: "unsure" },
          el("strong", {}, "⚠ Not sure this is what you meant"),
          el("ul", {}, l.match.reasons.map((r) => el("li", {}, r))),
          choicesFor(l))
      : null,
    heading("Look"),
    el("div", { class: "row wrap" },
      el("label", {}, "width ", el("input", { type: "number", min: 0.5, max: 12, step: 0.5, value: l.style.width, onchange: upd((e) => (l.style.width = +e.target.value || 1)) })),
      backdrop ? check("areas", "fill", "show the areas behind the lines (the runs' areas, for ski runs)") : check("fill", "fill"),
      check("labels", "labels", "show each feature's name"),
      l.style.labels ? el("label", { title: "label text size, in pixels" }, "size ", el("input", { type: "number", min: 8, max: 32, step: 1, value: l.style.labelSize || LABEL_SIZE, onchange: upd((e) => (l.style.labelSize = Math.max(8, Math.min(32, +e.target.value || LABEL_SIZE)))) })) : null,
      l.tags.type === "route" ? el("label", { title: "draw each route in its own colour, from OpenStreetMap" }, el("input", { type: "checkbox", checked: !!l.style.routeColors, onchange: upd((e) => { l.style.routeColors = e.target.checked; if (e.target.checked) l.style.colorBy = ""; }) }), " route colours") : null,
      isStopLayer(l) ? check("only the routes' stops", "onRoutes", "when the map has routes, show only their stops (from each route's stops in OpenStreetMap)") : null,
    ),
    // A heatmap of a field (js/map/core/heat.js), for point layers with one to weigh by (census blocks: people).
    heatables(l).length
      ? el("div", { class: "row" }, el("span", {}, "heatmap of"),
          el("select", { title: "draw the points as a density, so many per km²", onchange: upd((e) => { l.style.heat = e.target.value; }) },
            el("option", { value: "", selected: !l.style.heat }, "(dots)"),
            ...heatables(l).map((f) => el("option", { value: f.key, selected: l.style.heat === f.key }, f.label))))
      : null,
    // Colours from a plugin's field (js/map/plugins/): difficulty, frequency, a census figure, a tag; one at a time.
    colorables(l, state.fields.get(l.id)).length && !l.style.heat
      ? el("div", { class: "row" }, el("span", {}, "colour by"),
          el("select", { title: "colour them by one of these, a colour for each kind or range", onchange: upd((e) => { l.style.colorBy = e.target.value; if (e.target.value) l.style.routeColors = false; }) },
            el("option", { value: "", selected: !l.style.colorBy }, "(one colour)"),
            // Under headings where the fields have topics (census: housing, income…); each without
            // its checkbox wording's "colour by", which the list's own label says.
            ...groupedOptions(colorables(l, state.fields.get(l.id)), (f) => el("option", { value: f.key, selected: l.style.colorBy === f.key, title: f.colorByWhy || f.why || "" }, f.colorBy.replace(/^(?:colou?r|shade)\s+by\s+/i, "")))))
      : null,
    el("details", { class: "ed-more", open: !!rareOn }, el("summary", {}, `more: ${rare.map((x) => x.textContent.trim()).join(", ")}`), el("div", { class: "row wrap" }, ...rare)),
    filterable ? heading("Show only") : null,
    filterable ? el("div", { class: "ed-filters" }, l.where?.length ? el("span", {}, filtersText(l)) : el("span", { class: "muted" }, "all of them"), " ", toFilters) : null,
    heading("Layer"),
    el("div", { class: "row" },
      el("button", { class: "small", disabled: i === 0, onclick: move(-1), title: "draw under the layer above" }, "↑ move up"),
      el("button", { class: "small", disabled: i === spec.layers.length - 1, onclick: move(1), title: "draw over the layer below" }, "↓ move down"),
      el("span", { class: "spacer" }),
      el("span", { class: "muted" }, state.status.get(l.id) || "")),
    el("div", { class: "row" },
      el("label", { title: "hide it for now; it stays on the legend, greyed out, and isn't exported" },
        el("input", { type: "checkbox", checked: !l.style.visible, onchange: upd((e) => (l.style.visible = !e.target.checked)) }), " hidden"),
      el("span", { class: "spacer" }),
      el("button", { class: "small danger", onclick: () => deleteLayer(l) }, "Delete layer")),
    l.exclude?.length
      ? el("div", { class: "excluded" },
          el("span", { class: "muted" }, "Excluded:"),
          l.exclude.map((e) => el("span", { class: "chip", title: `${e.ref}: click to bring it back` },
            e.name, el("button", { class: "icon", title: "bring it back", onclick: () => setExcluded(l, { "@type": e.ref.split("/")[0], "@id": e.ref.split("/")[1], name: e.name }, false) }, "↺"))))
      : null,
    el("details", {}, el("summary", {}, l.source ? "Source" : "OSM query"), el("pre", {}, describeQuery(l, spec.bbox))),
  );
}

// A funnel, for filters: an SVG, not a character (⏷ is missing from many fonts, and shows as a box).
const funnel = () => { const span = el("span", { class: "funnel", "aria-hidden": "true" }); span.innerHTML = '<svg viewBox="0 0 10 10" width="9" height="9"><path d="M0.5 1h9L6 5.2V9L4 8V5.2z" fill="currentColor"/></svg>'; return span; };

// A layer's ⋯ on the legend: everything for it, without hover (phones).
function layerMenu(l, button) {
  closeLayerMenu();
  const i = state.spec.layers.indexOf(l);
  const n = state.spec.layers.length;
  const item = (label, fn, attrs = {}) => el("button", { role: "menuitem", ...attrs, onclick: (e) => { e.stopPropagation(); closeLayerMenu(); fn(); } }, ...[].concat(label));
  const move = (d) => () => { state.spec.layers.splice(i + d, 0, state.spec.layers.splice(i, 1)[0]); renderPanel(); renderMap(); };
  const menu = el("div", { id: "layermenu", role: "menu" },
    item("✎ Edit look…", () => { state.editing = l.id; renderPanel(); }),
    filterFields(l).length ? item([funnel(), " Filters…"], () => showFilters(l.id)) : null,
    item("↑ Move up", move(-1), { disabled: i === 0 }),
    item("↓ Move down", move(1), { disabled: i === n - 1 }),
    el("hr"),
    item("Delete layer", () => deleteLayer(l), { class: "danger" }));
  document.body.append(menu);
  const r = button.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 2, innerHeight - menu.offsetHeight - 4)}px`;
  menu.style.left = `${Math.max(4, Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 4))}px`;
  menu.querySelector("button:not([disabled])")?.focus();
}
function closeLayerMenu() { document.getElementById("layermenu")?.remove(); }
addEventListener("pointerdown", (e) => { if (!e.target.closest("#layermenu, .lmenu")) closeLayerMenu(); });
addEventListener("keydown", (e) => { if (e.key === "Escape") closeLayerMenu(); });
addEventListener("resize", closeLayerMenu);

// A layer's count on the legend: how many things (a trail in pieces is one), else its status ("loading…").
const legendCount = (l, status) => { const n = state.data.get(l.id)?._count?.shown; return Number.isFinite(n) ? n.toLocaleString("en") : status.replace(/ features.*$/, ""); };

// Part of the map: the title and a row per layer (hidden ones greyed out);
// click a row to list what's on it; filtered, how many of all ("10 of 216", with a funnel).
function renderLegend() {
  // Until named, the title follows the layers (also when deleted from the legend).
  if (!state.spec.titleSet) state.spec.title = state.spec.layers.map((l) => l.label).join(", ") || emptySpec().title;
  const t = $("#title");
  if (document.activeElement !== t) t.value = state.spec.title === emptySpec().title ? "" : state.spec.title;
  const rows = [];
  const stop = (e) => e.stopPropagation();
  for (const l of state.spec.layers) {
    const status = state.status.get(l.id) || "";
    const restyle = (fn) => (e) => { stop(e); fn(e); renderMap(); renderPanel(); };
    rows.push(el("li", {
      class: `layer${l.style.visible ? "" : " off"}${state.editing === l.id ? " editing" : ""}`,
      title: `${l.label} → ${l.conceptName}: click to list what's on it`,
      onclick: () => inspect(l.id),
    },
      swatch(l),
      el("span", { class: "name" }, l.label),
      // The alternatives are in the layer's editor.
      isUnsure(l) ? el("span", { class: "warn", title: "Not sure this is what you meant: click for alternatives", onclick: (e) => { stop(e); editLayer(l.id); } }, "⚠") : null,
      filteredBadge(l, stop) || el("span", { class: "count", title: status }, l.style.visible ? legendCount(l, status) : "hidden"),
      el("span", { class: "tools" },
        el("button", { class: "icon", title: l.style.visible ? "hide for now" : "show", "aria-label": l.style.visible ? "hide" : "show", onclick: restyle(() => (l.style.visible = !l.style.visible)) }, l.style.visible ? "👁" : "◌"),
        el("button", { class: "icon lmenu", title: "edit, filter, move or delete", "aria-label": `${l.label}: more`, "aria-haspopup": "menu", onclick: (e) => { stop(e); if (document.getElementById("layermenu")?.dataset.layer === l.id) return closeLayerMenu(); layerMenu(l, e.currentTarget); document.getElementById("layermenu").dataset.layer = l.id; } }, "⋯")),
    ));
    if (!l.style.visible) continue;
    if (leastNote(l)) rows.push(el("li", { class: "sub muted" }, leastNote(l)));
    for (const c of legendSubRows(l.style, state.data.get(l.id), state.fields.get(l.id), map.getZoom())) {
      const sw = el("span", { class: "swatch" });
      // (A note, "1 dot = 10 households": no swatch.)
      if (!c.note) sw.innerHTML = `<svg viewBox="0 0 18 18" width="18" height="18">${swatchSVG(subRowKind(swatchKind(l)), { ...l.style, color: c.color, width: c.width })}</svg>`;
      rows.push(el("li", { class: "sub" }, sw, c.label));
    }
  }
  // The pins, as a row like a layer's: clicked, their panel (issue #318).
  const pins = state.spec.pins || [];
  if (pins.length) rows.push(el("li", { class: "layer pins", title: "the pins: click to see them and their notes", onclick: () => { showSide("pins"); showPane("pins"); } },
    el("span", { class: "swatch pin-swatch" }, "📍"), el("span", { class: "name" }, "pins"), el("span", { class: "count" }, String(pins.length)),
    // (Room for a layer's 👁 and ⋯, so the counts line up; pins need neither.)
    el("span", { class: "tools", "aria-hidden": "true", style: "visibility: hidden" }, el("span", { class: "icon" }, "👁"), el("span", { class: "icon" }, "⋯"))));
  $("#legendrows").replaceChildren(...rows);
}

// A filtered layer's "10 of 216", with a funnel: its filters in words on hover; clicked, its panel at them.
function filteredBadge(l, stop) {
  const n = l.where?.length ? filteredCount(l) : null;
  if (!n) return null;
  return el("button", { class: "fbadge", title: `showing only: ${filtersText(l)}. Click to change`, onclick: (e) => { stop(e); showFilters(l.id); } },
    funnel(), ` ${n.shown.toLocaleString("en")} of ${n.total.toLocaleString("en")}`);
}

// Example requests, shown while the map is new: no layers, no pins, nothing said yet.
const mapIsEmpty = () => !state.spec.layers.length && !state.spec.pins?.length && !state.chat.some((m) => m.who === "user");
const EXAMPLES = ["parks and schools", "bus routes", "frequent transit", "bike lanes and trails", "grocery stores in red", "ward boundaries, labelled"];
function setupExamples() {
  $("#examples").replaceChildren(...EXAMPLES.map((t) => el("button", { onclick: () => { $("#input").value = t; onSend(); } }, t)));
}

// ---------- exports ----------
function download(name, text, type) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = () => state.spec.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "map";

const pictureTitle = () => (state.spec.title === emptySpec().title ? "" : state.spec.title);
const pictureSubtitle = () => state.spec.places.filter((p) => typeof p !== "string").map((p) => p.name).join(" · ");
const pictureLayers = () => state.spec.layers.map((l) => ({ ...l, geojson: state.data.get(l.id), fields: state.fields.get(l.id) }));

/**
 * Which part of the view the exported picture shows, in CSS px of the map:
 * all of it, or with places, their area plus a margin, widened where the
 * view has room to put the legend beside the area (legendCorner "tr" or
 * "tl") rather than over it. Its bounds are the lng/lat box of that part.
 */
function pictureFrame() {
  const c = map.getContainer();
  const W = c.clientWidth, H = c.clientHeight;
  const frame = (x0, y0, x1, y1, legendCorner = null) => {
    const sw = map.unproject([x0, y1]), ne = map.unproject([x1, y0]);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, bounds: [sw.lng, sw.lat, ne.lng, ne.lat], legendCorner, legend: L };
  };
  const L = legendSize({ title: pictureTitle(), subtitle: pictureSubtitle(), layers: pictureLayers().filter((l) => l.style.visible), pins: state.spec.pins });
  const area = areaGeometry();
  if (!area || map.getBearing() || map.getPitch()) return frame(0, 0, W, H);
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (co) => (typeof co[0] === "number" ? ((w = Math.min(w, co[0])), (e = Math.max(e, co[0])), (s = Math.min(s, co[1])), (n = Math.max(n, co[1]))) : co.forEach(walk));
  area.forEach((g) => walk(g.coordinates));
  const nw = map.project([w, n]), se = map.project([e, s]);
  let [bx0, by0, bx1, by1] = [nw.x, nw.y, se.x, se.y];
  // Pins and their labels (to the right of the pin, bold 12px) too.
  const measure = document.createElement("canvas").getContext("2d");
  measure.font = "700 12px sans-serif";
  state.spec.pins.forEach((pin, i) => {
    const pt = map.project([pin.lng, pin.lat]);
    if (pt.x < 0 || pt.y < 0 || pt.x > W || pt.y > H) return;
    bx0 = Math.min(bx0, pt.x - 10); by0 = Math.min(by0, pt.y - 10); by1 = Math.max(by1, pt.y + 10);
    bx1 = Math.max(bx1, pt.x + 14 + measure.measureText(pinName(pin, i)).width);
  });
  const PAD = 24;
  let x0 = Math.max(0, Math.floor(bx0 - PAD)), y0 = Math.max(0, Math.floor(by0 - PAD));
  let x1 = Math.min(W, Math.ceil(bx1 + PAD)), y1 = Math.min(H, Math.ceil(by1 + PAD));
  if (x1 - x0 < 100 || y1 - y0 < 100) return frame(0, 0, W, H);
  // Room for the legend beside the area, on whichever side has more.
  const right = W - x1 >= x0;
  let corner = null;
  if (right && W - x1 >= L.w) (x1 += L.w), (corner = "tr");
  else if (!right && x0 >= L.w) (x0 -= L.w), (corner = "tl");
  if (y1 - y0 < L.h) y1 = Math.min(H, y0 + L.h);
  return frame(x0, y0, x1, y1, corner);
}

/**
 * The frame's corner where the legend covers least: of our features drawn
 * (`features`, the picture's features alone, on transparent), pins, and the
 * area (better over the greyed outside than in it).
 */
function emptiestCorner(features, f) {
  const k = 4; // look at a quarter-size copy
  const cw = Math.max(1, Math.round(f.w / k)), ch = Math.max(1, Math.round(f.h / k));
  const ctx = el("canvas", { width: cw, height: ch }).getContext("2d", { willReadFrequently: true });
  ctx.drawImage(features, 0, 0, cw, ch);
  const px = ctx.getImageData(0, 0, cw, ch).data;
  const area = areaGeometry();
  const credits = creditsHeight(creditLines("", pictureLayers(), f.w, { terrain: shadingOn() }));
  const pins = state.spec.pins.map((p) => map.project([p.lng, p.lat])).map((pt) => [pt.x - f.x, pt.y - f.y]);
  const score = (corner) => {
    const x0 = corner[1] === "r" ? f.w - f.legend.w : 0;
    const y0 = corner[0] === "b" ? f.h - f.legend.h - (corner[1] === "r" ? credits : 0) : 0;
    const [x1, y1] = [x0 + f.legend.w, y0 + f.legend.h];
    let ink = 0, n = 0;
    for (let y = Math.max(0, Math.floor(y0 / k)); y < Math.min(ch, y1 / k); y++)
      for (let x = Math.max(0, Math.floor(x0 / k)); x < Math.min(cw, x1 / k); x++, n++) if (px[(y * cw + x) * 4 + 3] > 24) ink++;
    let inside = 0, samples = 0;
    if (area) for (let i = 0.5; i < 10; i++) for (let j = 0.5; j < 6; j++, samples++) {
      const ll = map.unproject([f.x + x0 + ((x1 - x0) * i) / 10, f.y + y0 + ((y1 - y0) * j) / 6]);
      if (inArea([ll.lng, ll.lat], area)) inside++;
    }
    const pinsIn = pins.filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1).length;
    return (n ? ink / n : 0) * 4 + (samples ? inside / samples : 0) + pinsIn;
  };
  return ["tl", "tr", "bl", "br"].map((c) => [c, score(c)]).sort((a, b) => a[1] - b[1])[0][0];
}

// The map's layers, legend, pins and credits as SVG, at the map's size.
function currentSVG(opts = {}) {
  const b = map.getBounds();
  const c = map.getContainer();
  return buildSVG({
    title: pictureTitle(),
    subtitle: pictureSubtitle(),
    bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
    width: c.clientWidth,
    height: c.clientHeight,
    layers: pictureLayers(),
    pins: state.spec.pins,
    area: areaGeometry() && [areaOutline(areaGeometry())],
    scrimOpacity: SCRIM_OPACITY,
    outsideColor: OUTSIDE_COLOR,
    ...opts,
  });
}

/**
 * The basemap as shown, as a PNG data URL at `scale` times the map's size:
 * its ground (with the area's scrim and outline), or its labels alone on
 * transparent. The other layers are hidden for one frame and the map's
 * canvas read, then all is put back.
 */
async function basemapSnapshot(scale, labels) {
  const base = new Set(basemapLayers.map((l) => l.id));
  const wanted = (l) => (labels ? base.has(l.id) && l.type === "symbol" : l.type === "background" || (base.has(l.id) && l.type !== "symbol") || l.id === "hillshade" || l.type === "heatmap" || ["outside", "area"].includes(l.source));
  const hide = map.getStyle().layers.filter((l) => !wanted(l) && map.getLayoutProperty(l.id, "visibility") !== "none").map((l) => l.id);
  const ratio = map.getPixelRatio();
  hide.forEach((id) => map.setLayoutProperty(id, "visibility", "none"));
  map.setPixelRatio(scale);
  try {
    await new Promise((r) => map.once("idle", r));
    return await new Promise((r) => {
      map.once("render", () => r(map.getCanvas().toDataURL("image/png")));
      map.triggerRepaint();
    });
  } finally {
    map.setPixelRatio(ratio);
    hide.forEach((id) => map.setLayoutProperty(id, "visibility", "visible"));
  }
}

const loadImage = async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
};

// The map as a PNG at twice its size, layered as on screen: the basemap's
// ground (with heatmaps, js/map/core/heat.js, read from the map's canvas too), our features, the basemap's labels, then our labels, pins, legend
// and credits (drawn as SVG). Made here, with a progress bar (a background
// tab would stall the map's drawing), then shown in a preview to open,
// download or copy.
async function exportPNG() {
  while (state.busy) await new Promise((r) => setTimeout(r, 200));
  const f = pictureFrame();
  // The scrim and area outline come with the basemap's ground.
  const opts = { background: "none", area: null, credit: "© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors", terrain: shadingOn(), zoom: map.getZoom(), bounds: f.bounds, width: f.w, height: f.h };
  const svgImage = async (only) => {
    const url = URL.createObjectURL(new Blob([currentSVG({ ...opts, only })], { type: "image/svg+xml" }));
    try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
  };
  const step = (fraction, detail) => setBusy(true, "Making the picture", { fraction, detail });
  try {
    const scale = 2;
    step(0, "drawing the layers…");
    // (The picture's areas finer than its pixels, as the map's on screen: #905.)
    await shapesIn(f.bounds, metresPerPixel(opts.zoom, (f.bounds[1] + f.bounds[3]) / 2) / scale).catch((err) => console.warn("huge shapes:", err));
    const features = await svgImage("features");
    step(0.2, "drawing the basemap…");
    const ground = await loadImage(await basemapSnapshot(scale, false));
    step(0.55, "drawing the basemap's labels…");
    const labels = await loadImage(await basemapSnapshot(scale, true));
    step(0.85, "putting it together…");
    opts.legendCorner = f.legendCorner || emptiestCorner(features, f);
    const overlay = await svgImage("overlay");
    const canvas = document.createElement("canvas");
    canvas.width = f.w * scale;
    canvas.height = f.h * scale;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f7f5f0";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // The basemap snapshots are of the whole view: their part in the frame.
    const part = [f.x * scale, f.y * scale, f.w * scale, f.h * scale];
    for (const [img, cut] of [[ground, true], [features], [labels, true], [overlay]]) {
      if (cut) ctx.drawImage(img, ...part, 0, 0, canvas.width, canvas.height);
      else ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
    const png = await new Promise((r) => canvas.toBlob(r, "image/png"));
    logEvent("app", `exported PNG ${canvas.width}×${canvas.height}`);
    setBusy(false);
    showPicture(png, f.w);
  } catch (err) {
    setBusy(false);
    say("sys", `Couldn't make the PNG: ${err.message}`);
    logEvent("error", `PNG export: ${err.stack || err.message}`);
  }
}

// The exported picture over the app, to open in a new tab, download or copy.
function showPicture(png, width) {
  const dlg = $("#picture");
  const url = URL.createObjectURL(png);
  const name = `${slug()}.png`;
  const img = dlg.querySelector("img");
  img.src = url;
  img.alt = pictureTitle() || "map";
  img.style.width = `${width}px`;
  const note = dlg.querySelector(".note");
  note.textContent = "";
  dlg.querySelector("[data-act=open]").onclick = () => window.open(url, "_blank");
  dlg.querySelector("[data-act=download]").onclick = () => el("a", { href: url, download: name }).click();
  const copy = dlg.querySelector("[data-act=copy]");
  copy.hidden = !(navigator.clipboard?.write && window.ClipboardItem);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      note.textContent = "Copied.";
    } catch (err) {
      note.textContent = `Couldn't copy: ${err.message}`;
    }
  };
  dlg.querySelector("[data-act=close]").onclick = () => dlg.close();
  dlg.onclose = () => URL.revokeObjectURL(url);
  dlg.onclick = (e) => e.target === dlg && dlg.close(); // a click outside the picture
  dlg.showModal();
}

async function exportGeoJSONFile() {
  // (Every shape whole, not a coarse outline: #905.)
  await shapesIn(null).catch((err) => console.warn("huge shapes:", err));
  const fc = exportGeoJSON(state.spec.layers.map((l) => ({ ...l, geojson: state.data.get(l.id) })), state.spec.pins);
  download(`${slug()}.geojson`, JSON.stringify(fc), "application/geo+json");
}

// ---------- manual controls ----------
async function manualAdd() {
  const phrase = $("#addphrase").value.trim();
  if (!phrase) return;
  const tagGuess = phrase.includes("=") ? phrase : "";
  const l = featureToLayer(state.catalog, { phrase, osm: tagGuess }, state.spec.layers.map((x) => x.style.color));
  if (!l) return say("sys", `No OSM concept matched "${phrase}". Try different words or key=value tags.`);
  $("#addphrase").value = "";
  say("sys", `Added ${describeLayer(l)}`);
  offerChoices([l]);
  state.spec.layers.push(l);
  renderPanel();
  if (await resolveArea({ later: true })) await fetchLayers([l.id]);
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
// A new map of the same area. The one before stays in your maps.
function newMap() {
  if (state.busy) return;
  saveNow();
  const { places, bbox } = state.spec;
  showMap(newId(), null, { ...emptySpec(), places, bbox });
  afterSwitch();
  say("sys", `Started a new map of ${describeArea(state.spec)}. Describe what you want.`);
}

// ---------- share links ----------
async function copyShareLink() {
  const link = await shareLink(state.spec, location.href.split("#")[0]);
  logEvent("app", `share link: ${link.length} characters`);
  try {
    await navigator.clipboard.writeText(link);
    setBusy(false, `Link copied (${link.length} characters). Whoever opens it sees this map with today's data.`);
  } catch {
    prompt("Copy this link:", link);
  }
}

// Open the map in the page's #map=… link, if any, as a new map of yours
// (the one open before stays in your maps). The address then names the new
// map, so a reload shows it as it is by then.
async function openShareHash() {
  if (!isShareHash(location.hash)) return false;
  const hash = location.hash;
  let spec;
  try {
    spec = await specFromHash(hash);
  } catch (e) {
    history.replaceState(null, "", location.pathname + location.search + (state.mapId && lastSaved.spec !== null ? mapHash(state.mapId) : ""));
    say("sys", `Couldn't open that map link: ${e.message}.`);
    return false;
  }
  saveNow();
  history.replaceState(null, "", location.pathname + location.search);
  if (spec.places.length) spec.bbox = null; // look the places up again, and fit the map to them
  showMap(newId(), null, spec);
  // Its last layer's panel opened, as when the chat adds one (inspectChanged).
  const top = spec.layers.filter((l) => l.style.visible).at(-1);
  if (top) inspect(top.id);
  if (!spec.places.length && spec.bbox) map.fitBounds([[spec.bbox[0], spec.bbox[1]], [spec.bbox[2] + (crosses(spec.bbox) ? 360 : 0), spec.bbox[3]]], { padding: fitPadding(), duration: 0 });
  say("sys", `Opened a shared map: ${spec.title}. It's kept as a new map; your others are under ☰ → Your maps.`);
  saveNow(); // a shared map is worth keeping as it is
  return true;
}

// /map?q=…: run the request in the address as a new map (the one open before
// stays in your maps). It's taken off the address, so a reload doesn't run it
// again.
async function runAsk(text) {
  history.replaceState(null, "", location.pathname + location.hash);
  saveNow();
  showMap(newId(), null, emptySpec());
  afterSwitch();
  $("#input").value = text;
  timeFromLoad = true;
  await onSend();
}

// The map to open at start: the one in the address (#m=…, there while you
// work on a map, so a reload keeps it), else a new one; the maps you changed
// last are offered on it (recentMapsBox).
async function openStartMap() {
  const { id: said, view } = readMapHash(location.hash) || {};
  if (said !== undefined) {
    const m = isId(said) ? await store.get(said) : null;
    // (The view in the address, if any, over the one saved.)
    if (m) { showMap(said, view ? { ...m, view } : m); return true; }
    showMap(newId(), null);
    say("sys", "The map in that address isn't saved in this browser (maps are kept in the browser they were made in), so here's a new one.", { keep: false });
    return false;
  }
  showMap(newId(), null);
  return false;
}

// A map's picture in the lists (a grey box until it has one: it's taken as the map is seen).
const thumbOf = (r) => (r.thumb ? el("img", { class: "mp-thumb", src: r.thumb, alt: "" }) : el("span", { class: "mp-thumb none" }));
// Your maps changed last, to open in a click, under the welcome on a new map.
async function recentMapsBox() {
  const all = await store.list();
  const rows = mapRows(all, { max: RECENT_MAPS });
  if (!rows.length) return;
  const box = el("div", { class: "msg sys recent-maps" },
    el("div", { class: "muted" }, "Or go back to one of your maps:"),
    ...rows.map((r) => el("button", { class: "recent-map", title: "open this map", onclick: () => { if (!state.busy) switchMap(r.id); } },
      thumbOf(r), el("span", { class: "mp-text" }, el("span", { class: "mp-title" }, r.title), el("span", { class: "mp-sub muted" }, r.sub)))),
    all.length > rows.length ? el("button", { class: "linkish", onclick: showMaps }, `All ${all.length} maps…`) : "");
  $("#log").append(box);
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

// What a map needs before its first layer that doesn't depend on the place (the
// place index, the map data's header, the boundary file's pointer), started once a
// map is about to be drawn or asked for, so it's read alongside the rest of startup
// and not one after another. Not on every page view: the map data is someone
// else's server.
let warmed = false;
function warmUp() {
  if (warmed) return;
  warmed = true;
  warmPlaces();
  warmData();
}

async function boot() {
  // A link that asks for a map (?q=…), or opens one (#…): it will be drawn.
  if (askOf(location.search) || location.hash.length > 1) warmUp();
  // The catalog too, while the saved maps open.
  const catalog = loadCatalog();
  catalog.catch(() => {}); // (awaited below, which reports it)
  $("#send").onclick = onSend;
  // ✕ closes the panel.
  $("#sideclose").onclick = () => {
    const tab = state.sideTab;
    if (tab === "here") return closeHere();
    if (tab === "layer") state.inspecting = null;
    state.sideTab = null;
    renderSide();
  };
  $("#sideedit").onclick = () => editLayer(state.inspecting);
  $("#undo").onclick = async () => {
    if (state.busy) return;
    try {
      await undo();
    } finally {
      setBusy(false);
    }
  };
  chatSuggest = setupPinSuggest();
  // Typing a message: it will be asked.
  for (const id of ["#input", "#areainput"]) $(id).addEventListener("focus", warmUp, { once: true });
  $("#input").addEventListener("keydown", (e) => {
    if (chatSuggest.key(e)) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSend(); }
  });
  $("#new").onclick = newMap;
  $("#mapsbtn").onclick = showMaps;
  $("#png").onclick = exportPNG;
  // The ☰ menu (new map, export, share): opens on click, closes on a pick or a click elsewhere.
  const menu = $("#menu");
  const showMenu = (on) => { menu.hidden = !on; $("#menubtn").setAttribute("aria-expanded", String(on)); };
  $("#menubtn").onclick = (e) => { e.stopPropagation(); showMenu(menu.hidden); };
  menu.addEventListener("click", () => showMenu(false));
  addEventListener("click", (e) => !menu.contains(e.target) && showMenu(false));
  setupExamples();
  $("#geojson").onclick = exportGeoJSONFile;
  $("#sharelink").onclick = copyShareLink;
  $("#addbtn").onclick = manualAdd;
  $("#addphrase").addEventListener("keydown", (e) => e.key === "Enter" && manualAdd());
  $("#reloadview").onclick = reloadForView;
  setupAreaSearch();
  $("#applyspec").onclick = applySpecJSON;
  $("#title").onchange = (e) => {
    const t = e.target.value.trim();
    state.spec.title = t || emptySpec().title;
    state.spec.titleSet = !!t; // emptied: back to following the layers
    saver.schedule();
  };
  $("#basemap").onchange = (e) => setBasemapVisible(e.target.checked);
  $("#copylog").onclick = copySessionLog;

  store = await openMapStore();
  await migrateLegacy(store, { area: describeArea });
  const restored = await openStartMap();
  // The last map, drawn again.
  if (restored && (state.spec.layers.length || state.spec.places.length)) warmUp();
  // Its area's outlines and its layers' data read now, by its box, not once the basemap
  // has loaded and drawn (map "load", some 0.5 s): resolveArea and fetchLayers then find
  // them read, or on their way.
  if (restored) readAhead(state.spec);
  if (!store.durable) say("sys", "This browser won't let the app keep maps, so this one lasts only until the tab is closed.", { keep: false });
  setupSheet(map); // phones: the panel as a sheet over the map (js/map/core/sheet.js)
  map.on("moveend", () => {
    refreshLabels();
    renderLegend(); // swatches: areas may have become dots, or shapes again
    saver.schedule();
    updateReloadButton();
  });
  addEventListener("pagehide", () => saver.flush());
  addEventListener("visibilitychange", () => document.visibilityState === "hidden" && saver.flush());

  captureErrors();
  setContext("page", location.href);
  setContext("browser", navigator.userAgent);
  setContext("basemap", basemapError ? `unavailable (${basemapError})` : BASEMAP_STYLE_URL);
  if (!restored || !state.chat.length) {
    say("sys", isNarrow()
      ? "Say where and what the map should show (“parks in Guelph, ON”), or pick a place and try one of these:"
      : "Pick a place on the map (top left), then say what the map should show, or try one of these:", { keep: false });
    if (!restored) await recentMapsBox();
  }
  state.catalog = await catalog;
  // Lists of brands by country (js/map/core/brands.js); without them, a layer leaves those brands out.
  state.brandLists = loadBrandLists().catch((err) => (logEvent("error", `brand lists: ${err.message}`), null));
  await mapReady;
  const opened = await openShareHash();
  const ask = opened ? null : askOf(location.search);
  renderPanel();
  if (ask) return runAsk(ask).then(listenForHash);
  // The area's outlines are read again too: a map of places and pins, with
  // no layers, needs them as much.
  if (opened || (restored && (state.spec.layers.length || state.spec.places.length))) {
    if (!opened && state.spec.layers.length) say("sys", `Opened “${state.spec.title}”; re-reading ${state.spec.layers.length} layer(s)…`, { keep: false });
    await timed("from page load", showWholeMap);
  }
  listenForHash();
}

// A link pasted into this tab's address bar changes only the hash: a shared
// map, or another of your maps.
function listenForHash() {
  addEventListener("hashchange", async () => {
    if (state.busy) return;
    const { id, view } = readMapHash(location.hash) || {};
    if (id !== undefined && id === state.mapId) return view && map.jumpTo(view);
    if (id !== undefined) return isId(id) ? switchMap(id) : say("sys", "That map isn't saved in this browser.", { keep: false });
    if (!(await openShareHash())) return;
    afterSwitch();
    await timed("from opening the map", showWholeMap);
  });
}

// Draw state.spec from scratch: its area, then every layer.
async function showWholeMap() {
  try {
    if (await resolveArea({ later: true })) await fetchLayers(state.spec.layers.map((l) => l.id));
  } finally {
    setBusy(false);
  }
}

boot().catch((e) => say("sys", `Startup error: ${e.message}`));
