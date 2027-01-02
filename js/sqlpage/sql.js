// sql.html: a SQL box, its answer as a table (and on the map: its shapes, or lon and lat), and a
// log of every request the index's reader made. SQLite runs in one worker (db.js), the
// reader in another (reader.js); they share memory, which needs the page cross-origin
// isolated: _headers (tools/build.mjs) says so for the page and its workers.
// ?names=planet-names-YYYYMMDD: another build's name index (as js/map/core/data.js).
import { FROM } from "../pages/provenance.js";
import { toCSV, toGeoJSON, toSheets, shapeColumn } from "./export.js";
import { paramsOf, strayParamsOf, valueOf, isViewport, viewportBox, viewportText, viewportOf, viewportShape, linkHashOf } from "./params.js";
import { layerQueries } from "./ctes.js";
import { isBare, layerColors, rowKnobs, DEFAULT, MAP_MAX, mapCut } from "./layers.js";
import { coarseIn, metresPerPixel } from "../map/core/coarse.js";
import { outlinesOf } from "./outlines.js";
import { tinyDots } from "./tiny.js";
import { manyCorners, firstZoom, inDetail, sentDetail, moreDetail, shapeAt } from "../pages/detail.js";
import { EXAMPLES, thumbOf } from "./examples.js";
import { readLines } from "./reads.js";
import { openHelp, elsewhere, HELP_URL } from "./help.js";
import { osmUrl, webLink } from "./cells.js";
import { tagLinks } from "../shared/taglinks.js";
import { STRIP, SHRUNK, stripIndex } from "./strip.js";
import { rowsTable } from "./rows.js";
import { denseZoomOf } from "./density.js";
import { LIVE_GOBLIN, LIVE_NAMES } from "../shared/live.js";
import { latestUrl, readLatest, buildUrl, whenOf } from "../shared/latest.js";
import { gone } from "../pages/gone.js";
const SHEET = "https://sheets.new"; // (Google's: a new sheet of the reader's own)
const $ = (id) => document.getElementById(id);
// A dot's white edge: a third of its radius (size, default 6), at most 2 px; and (zoomed) none
// at zoom 10, all of it by 13, so that a crowd of small dots isn't mostly edge.
function dotEdge(zoomed = true) {
  const edge = ["min", 2, ["/", ["coalesce", ["get", "_size"], 6], 3]];
  return zoomed ? ["interpolate", ["linear"], ["zoom"], 10, 0, 13, edge] : edge;
}
const BUDGET = 5; // (MB: the budget input's default, sql.html)
// (The outline of the shape of the row under the pointer, sql.js light.)
const LIT = "#f59e0b";
// The benchmark's queries: one of each shape (see bench()).
const BENCH = [
  ["one address", `select address, lon, lat from pois where address match '327 northlake dr waterloo'`],
  ["Tim Hortons in Ontario, by kind", `select osm_summary(tags), count(*) from pois where name match 'tim hortons' and within(geom, 'Ontario') group by 1`],
  ["every address on a street", `select count(*), avg(lon), avg(lat) from pois where address match 'king st waterloo'`],
  ["a join: 35s near Kitchener's Tim Hortons", `select count(*) from pois n, pois a where n.name match 'tim hortons' and within(n.geom, 'Kitchener') and a.address match '35 kitchener' and abs(a.lon - n.lon) < 0.01 and abs(a.lat - n.lat) < 0.01`],
  ["the first 5 Tim Hortons", `select name, lon, lat from pois where name match 'tim hortons' limit 5`],
];

const named = (k, d) => (/^[a-z0-9-]+$/.test(new URLSearchParams(location.search).get(k) || "") ? new URLSearchParams(location.search).get(k) : d);
const NAMES = named("names", LIVE_NAMES);
// The map's data (a goblin sidecar), for pois: the map's own (js/map/core/data.js GOBLIN_URL).
// The requests' drawer, opened (localStorage): shut unless so.
const LOG_OPEN = "sql-log-open";
const GOBLIN = named("goblin", LIVE_GOBLIN);
// On a local server, as the map (js/map/core/data.js): ?goblinurl= and ?namesurl=, a build
// tools/serve.mjs --goblins serves (/goblins/<name>), in place of a name's (tools/bench/ours.mjs).
const localUrl = (k) => {
  const v = ["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).get(k);
  return v ? new URL(v, location.href).href.replace(/\/+$/, "") : null;
};
// ?latest: with the edits since (js/shared/latest.js), over the build they're of. One that can't be
// read: the full build alone, which the header says.
const LATEST = latestUrl();
let latest = null, noLatest = null;
if (LATEST) try { latest = { url: LATEST, ...await readLatest(LATEST) }; } catch (e) { noLatest = e.message; }
const GOBLIN_URL = latest ? buildUrl(latest.build) : localUrl("goblinurl") || `https://files.furfle.com/site/goblin/${GOBLIN}`;
const NAMES_URL = latest ? buildUrl(latest.names) : localUrl("namesurl") || `https://files.furfle.com/site/goblin/${NAMES}`;
// The help (help.js): its button, or "?" outside the query's box. Try it: an example loaded
// and run, once start() has said how (else: only loaded).
let tryIt = ({ sql }) => { $("sql").value = sql; };
// (Opening it: done with the strip, which shrinks.)
let leftStrip = () => {};
const help = (page) => { leftStrip(); return openHelp({ examples: EXAMPLES, onTry: (ex) => tryIt(ex), page, current: () => EXAMPLES.find((e) => e.sql.trim() === $("sql").value.trim())?.label }); };
// A help button: the help; ctrl-, shift- or middle-clicked, its page of its own (/sql/help),
// at the same page, in a new tab or window.
function helpButton(b, page) {
  const away = () => window.open(HELP_URL + (page ? `#${page}` : ""), "_blank", "noopener");
  b.addEventListener("click", (e) => (elsewhere(e) ? away() : help(page)));
  b.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); away(); } });
}
for (const id of ["help", "guide"]) helpButton($(id));
// The help's page for a query's error, and what to call it: the table's (its needs, its
// columns), the budget's, the functions'; else none.
const TABLE_NAMES = ["pois"];
function helpFor(error, sql) {
  const table = new RegExp(String.raw`\bfrom\s+(${TABLE_NAMES.join("|")})\b`, "i").exec(sql)?.[1]?.toLowerCase();
  if (/^over budget/.test(error)) return ["budget", "The read budget"];
  if (/^(within|nearest|around|outline)\b/.test(error)) return ["functions", "Places & geometry"];
  const named = new RegExp(String.raw`^(${TABLE_NAMES.join("|")})\b`).exec(error)?.[1];
  if (named) return [named, named];
  if (/^like '|^no such column/.test(error) && table) return [table, table];
  return null;
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
  e.preventDefault(); help();
});
if (!crossOriginIsolated) $("status").textContent = "This page needs to share memory between its workers, and this browser won't let it (it needs the page cross-origin isolated).";
else start();

function start() {
  // (The workers first: they load while the map is made, #1002.)
  const ctrl = new SharedArrayBuffer(16), data = new SharedArrayBuffer(4 << 20);
  const { port1, port2 } = new MessageChannel();
  // (The engine: tools/sql-rs, as WASM.)
  const reader = new Worker(new URL("../sqlwasm/reads.js", import.meta.url), { type: "module", name: FROM });
  const db = new Worker(new URL("../sqlwasm/db.js", import.meta.url), { type: "module" });
  for (const [w, who] of [[reader, "The index's reader"], [db, "SQLite"]]) w.addEventListener("error", (e) => { $("status").textContent = `${who} didn't start: ${e.message || "an error"}`; });
  reader.postMessage({ port: port1, ctrl, data, base: NAMES_URL, goblin: GOBLIN_URL, latest }, [port1]);
  db.postMessage({ port: port2, ctrl, data, build: GOBLIN_URL.split("/").pop(), latest }, [port2]);

  const map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/positron", center: [-80.52, 43.46], zoom: 11, attributionControl: false });
  // Its credits (#803): on a desktop's layout, always shown; on a phone's (css/sql.css, 800
  // px), MapLibre's own, folded into an ⓘ button on a narrow map. Made again when the
  // window crosses from one to the other.
  const desktop = matchMedia("(min-width: 801px)");
  let credits = null;
  const showCredits = () => {
    if (credits) map.removeControl(credits);
    credits = new maplibregl.AttributionControl({ compact: desktop.matches ? false : undefined, customAttribution: "<a href=\"https://maplibre.org/\">MapLibre</a>" });
    map.addControl(credits);
  };
  showCredits();
  desktop.addEventListener("change", showCredits);
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  // The map's zoom, under its buttons. (Down to a tenth, not to the nearest: 12.96 isn't 13 yet.)
  const zoomed = document.createElement("div");
  zoomed.className = "maplibregl-ctrl zoom-now";
  zoomed.title = "The map's zoom level";
  const showZoom = () => { zoomed.textContent = `z${(Math.floor(map.getZoom() * 10 + 1e-6) / 10).toFixed(1)}`; };
  map.addControl({ onAdd: () => zoomed, onRemove: () => zoomed.remove() }, "top-right");
  map.on("zoom", showZoom);
  showZoom();
  // Where you are: a dot, and the map there, once. (Not trackUserLocation: that takes the map from
  // a query's results back to you. In the browser alone: only the map's tiles are asked for.)
  map.addControl(new maplibregl.GeolocateControl(), "top-right");
  // :viewport (#717): the map's view when a query runs; a link's own box, exactly, until
  // the map is moved by hand, or to where you are (fitting the map to it shows a little more).
  let linkView = null;
  map.on("movestart", (e) => { if (e.originalEvent || e.geolocateSource) linkView = null; });
  const viewNow = () => linkView || viewportBox(map.getBounds().toArray().flat());
  // (A link's or an example's :viewport, "w,s,e,n": the map there, and that box used.)
  const viewTo = (text) => { const box = viewportOf(text); if (box) { linkView = box; map.fitBounds([box.slice(0, 2), box.slice(2)], { duration: 0 }); } return !!box; };
  // (The rows' shapes last drawn: a query done before the map's style loaded, a link's
  // run at once, is drawn once it has, not lost.)
  let onMap = { type: "FeatureCollection", features: [] };
  // (Big results, #984, as the main map's big layers: their shapes with only the detail to
  // see them all at once, then more round the view as it moves (js/pages/detail.js). The
  // rows, the table and the downloads keep their whole shapes.)
  let detail = null; // what's been sent (sentDetail), and its features (fc)
  const forMap = (fc) => {
    if (!manyCorners(fc)) { detail = null; return fc; }
    const zoom = firstZoom(fc);
    const sent = inDetail(fc, zoom);
    detail = { ...sentDetail(fc, zoom), fc };
    return sent;
  };
  const moreInView = () => {
    const src = map.getSource("rows");
    if (!detail || !src) return;
    const b = map.getBounds();
    const update = moreDetail(detail.fc, detail, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], map.getZoom());
    if (update.length) src.updateData({ update });
  };
  map.on("moveend", moreInView);
  // The huge shapes that came as outlines (outlines.js), of the result shown: those too coarse
  // for the view (more than a pixel off, as the main map's), read whole and drawn in their
  // place. Asked once the rows are drawn and the map has moved to them, never of the view the
  // query was run from; and again each time the map has moved.
  let outlined = null, reading = false, running = false, layering = 0;
  async function wholeInView() {
    const mine = outlined;
    if (!mine?.left || reading || running || layering) return;
    const b = map.getBounds(), pixel = metresPerPixel(map.getZoom(), map.getCenter().lat);
    const ids = coarseIn(onMap.features, [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], pixel).map((r) => r.replace("/", ""));
    if (!ids.length) return;
    reading = true;
    note("reading whole shapes…");
    let failed = null;
    try { await mine.whole(ids); } catch (e) { failed = e; }
    reading = false;
    // (Another query's rows are shown, or it's running: its own turn comes.)
    if (outlined !== mine || running) return wholeInView();
    note(null);
    problem(failed && `rough shapes shown: the whole ones couldn't be read (${failed.message})`);
    // (The map may have moved meanwhile. After a failure, not till it does.)
    if (!failed) wholeInView();
  }
  map.on("moveend", wholeInView);
  map.on("load", () => {
    map.addSource("rows", { type: "geojson", data: forMap(onMap) });
    map.addSource("dots", { type: "geojson", data: dots });
    map.addSource("heat", { type: "geojson", data: heatOf() });
    // (Areas, then lines and areas' edges, then points: each shape as what it is.)
    // (Multi- too: collect()'s.)
    const is = (...t) => ["in", ["geometry-type"], ["literal", t]];
    const area = is("Polygon", "MultiPolygon"), line = is("LineString", "MultiLineString"), point = is("Point", "MultiPoint");
    // (Each row's colour: its layer's or its own, layers.js; one MapLibre can't read, the default.)
    const color = ["to-color", ["get", "_colour"], DEFAULT];
    // (And its opacity, size and label, where it has them: layers.js rowKnobs.)
    const op = (d) => ["coalesce", ["get", "_op"], d], size = (d) => ["coalesce", ["get", "_size"], d];
    // (A dot's white edge: a third of its radius, at most 2 px, and none zoomed out, where a crowd
    // of them was more edge than dot.)
    const edge = dotEdge();
    map.addLayer({ id: "rows-fill", type: "fill", source: "rows", filter: area, paint: { "fill-color": color, "fill-opacity": op(0.15) } });
    map.addLayer({ id: "rows-line", type: "line", source: "rows", filter: ["any", area, line], paint: { "line-color": color, "line-width": size(2), "line-opacity": ["case", area, 1, op(1)] } });
    // (A big result's points as their density when zoomed out: density() says from where.)
    map.addLayer({ id: "rows-heat", type: "heatmap", source: "heat", filter: ["<", ["zoom"], ["coalesce", ["get", "_z"], 99]], layout: { visibility: "none" }, paint: { "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(37,99,235,0)", 0.08, "rgba(147,197,253,0.55)", 0.3, "rgba(96,165,250,0.8)", 0.6, "#2563eb", 1, "#1e3a8a"] } });
    // (A line or area too small to see at this zoom: a dot too, tiny.js, as a point is drawn.)
    map.addLayer({ id: "rows-dot", type: "circle", source: "dots", filter: ["<", ["zoom"], ["get", "_z"]], paint: { "circle-radius": size(6), "circle-color": color, "circle-opacity": op(1), "circle-stroke-color": "#fff", "circle-stroke-width": edge, "circle-stroke-opacity": op(1) } });
    map.addLayer({ id: "rows", type: "circle", source: "rows", filter: point, paint: { "circle-radius": size(6), "circle-color": color, "circle-opacity": op(1), "circle-stroke-color": "#fff", "circle-stroke-width": edge, "circle-stroke-opacity": op(1) } });
    map.addLayer({ id: "rows-label", type: "symbol", source: "rows", filter: ["has", "_text"], layout: { "text-field": ["get", "_text"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-offset": ["case", point, ["literal", [0, 1.2]], ["literal", [0, 0]]], "text-anchor": ["case", point, "top", "center"], "text-max-width": 10 }, paint: { "text-color": "#111827", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
    // The row under the pointer in the table: its shape, picked out over the rest. (A source of
    // its own: a filter changed on "rows" has MapLibre make all its tiles again, #1210.)
    map.addSource("lit", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "rows-lit-fill", type: "fill", source: "lit", filter: area, paint: { "fill-color": color, "fill-opacity": 0.4 } });
    map.addLayer({ id: "rows-lit-line", type: "line", source: "lit", filter: ["any", area, line], paint: { "line-color": LIT, "line-width": ["+", size(2), 3] } });
    map.addLayer({ id: "rows-lit", type: "circle", source: "lit", filter: point, paint: { "circle-radius": ["+", size(6), 3], "circle-color": color, "circle-stroke-color": LIT, "circle-stroke-width": 3 } });
    density(...shownDensity);
    // A shape clicked: its row, in the drawer and in the table. One for the click, of what's
    // under it (#802): a point, else a line or an area's edge, else the smallest area, so a
    // park drawn over what's in it doesn't take every click.
    const SHAPES = ["rows", "rows-dot", "rows-line", "rows-fill"];
    const span = (g) => {
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      const add = (c) => { if (typeof c[0] === "number") { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); } else c.forEach(add); };
      add(g.coordinates);
      return (e - w) * (n - s);
    };
    const pick = (hits) => {
      for (const id of ["rows", "rows-dot", "rows-line"]) { const f = hits.find((h) => h.layer.id === id); if (f) return f; }
      const fills = hits.filter((h) => h.layer.id === "rows-fill");
      return fills.length ? fills.reduce((a, b) => (span(b.geometry) < span(a.geometry) ? b : a)) : null;
    };
    // (Not a layer's with nothing to show but itself, a circle, say: as the map under it.)
    const under = (p) => {
      const at = (box, layers) => map.queryRenderedFeatures(box, { layers }).filter((h) => !h.properties._bare);
      const near = at([[p.x - 3, p.y - 3], [p.x + 3, p.y + 3]], SHAPES.slice(0, 3));
      return pick(near.length ? near : at(p, SHAPES.slice(3)));
    };
    // (The row under the pointer on the map: its shape picked out, once a frame. Not marked in
    // the table: that was too distracting.)
    let over = -1, overQueued = null;
    const hoverAt = (p) => {
      overQueued = p;
      if (overQueued && over === -2) return;
      requestAnimationFrame(() => {
        const q = overQueued;
        overQueued = null;
        if (!map.getLayer("rows") || !shown) return;
        const i = (q && under(q))?.properties.row ?? -1;
        map.getCanvas().style.cursor = i >= 0 ? "pointer" : "";
        if (i === over) return;
        over = i;
        light(i);
      });
    };
    map.on("mousemove", (e) => hoverAt(e.point));
    map.getCanvas().addEventListener("mouseleave", () => hoverAt(null));
    {
      // (Its ×, or Escape, closes it; not an Escape that shut the help.)
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".help-back")) unpick();
      });
      map.on("click", (e) => {
        if (!map.getLayer("rows")) return;
        const { x, y } = e.point;
        // (Its density, zoomed out: a click on it zooms in towards its circles.)
        if (heat && map.getZoom() < dense - 0.5 && map.queryRenderedFeatures([[x - 12, y - 12], [x + 12, y + 12]], { layers: ["rows", "rows-dot"] }).length) {
          map.easeTo({ center: e.lngLat, zoom: Math.min(dense, map.getZoom() + 3) });
          return;
        }
        const i = under(e.point)?.properties.row;
        if (i == null || !shown) return unpick();
        drawer(i, e.lngLat);
        e.preventDefault();
      });
    }
  });
  // A big result's points (density.js): as density up to the zoom they're circles from, `dense`
  // (null: circles at every zoom); a result with its own colours as small dots, else a
  // heatmap, which can't tell them apart. (Its own sizes, kept: circles, as it asked.)
  let dense = null, heat = false, shownDensity = [null, false];
  // (What's in the density: the points, and the dots of shapes too small to see, tiny.js.)
  let dots = { type: "FeatureCollection", features: [] };
  const heatOf = () => ({ type: "FeatureCollection", features: heat ? [...onMap.features.filter((f) => /Point$/.test(f.geometry.type)), ...dots.features] : [] });
  const density = (zoom, coloured) => {
    [dense, heat] = [zoom, zoom != null && !coloured];
    if (!map.getLayer("rows")) return;
    const op = ["coalesce", ["get", "_op"], 1], size = ["coalesce", ["get", "_size"], 6];
    const fade = (from, to) => (zoom == null ? to : ["interpolate", ["linear"], ["zoom"], zoom - 1, from, zoom, to]);
    map.setLayoutProperty("rows-heat", "visibility", heat ? "visible" : "none");
    if (heat) {
      map.setPaintProperty("rows-heat", "heatmap-opacity", ["interpolate", ["linear"], ["zoom"], zoom - 1, 0.9, zoom, 0]);
      map.setPaintProperty("rows-heat", "heatmap-radius", ["interpolate", ["exponential", 1.5], ["zoom"], 0, 2, zoom, 8]);
      map.setPaintProperty("rows-heat", "heatmap-intensity", ["interpolate", ["exponential", 2], ["zoom"], 0, 0.1, zoom, 1]);
    }
    for (const id of ["rows", "rows-dot"]) {
      map.setPaintProperty(id, "circle-opacity", fade(heat ? 0 : op, op));
      map.setPaintProperty(id, "circle-stroke-opacity", fade(0, op));
      map.setPaintProperty(id, "circle-radius", fade(heat ? 0 : 1.5, size));
      map.setPaintProperty(id, "circle-stroke-width", zoom == null ? dotEdge() : fade(0, dotEdge(false)));
    }
  };
  let shown = null;
  let shownTable = null; // (rows.js: the result's table, its rows picked from the map)
  // (A row's shape, picked out on the map: its index, or -1 for none. Once a frame, however
  // many rows the pointer's gone over; `again`: the same row, its shape or the zoom another.)
  let lit = -1, lighting = false, picked = -1; // (picked: the row in the drawer, below)
  const light = (i, again = false) => {
    // (None: the row in the drawer, if there is one, stays picked out.)
    if (i < 0 && picked >= 0) i = picked;
    if (i === lit && !again) return;
    lit = i;
    if (lighting) return;
    lighting = true;
    requestAnimationFrame(() => {
      lighting = false;
      const f = lit < 0 ? null : onMap.features.find((f) => f.properties.row === lit);
      // (Of a big result, with the detail what's drawn has: moreDetail.)
      const zoom = detail && map.getZoom() <= 13 ? Math.floor(map.getZoom()) + 2 : Infinity;
      map.getSource("lit")?.setData({ type: "FeatureCollection", features: f ? [{ ...f, geometry: shapeAt(f.geometry, zoom) }] : [] });
    });
  };
  map.on("moveend", () => { if (lit >= 0) light(lit, true); });
  // A row clicked on the map: in a drawer docked to the map (below it on a phone's, beside it
  // on a wide one's), not a popup over what was clicked; its shape kept picked out, and the map
  // moved if the drawer would cover where it was clicked. Its tags shown, foldable: "12 keys ▾".
  // (Made when first wanted: el is defined below.)
  let drawerEl = null;
  // (While it's open on a wide screen, the query and its table slide aside for the map, the
  // table's first columns still showing (css/sql.css, body.drawn). A button at the pane's top
  // brings the query back.)
  let backTab = null;
  const wide = () => matchMedia("(min-width: 801px)").matches;
  function aside(on, then) {
    document.body.classList.toggle("drawn", on);
    if (!backTab) {
      backTab = Object.assign(el("button", "back-tab", "Query »"), { type: "button", title: "The query, and the table's width, back" });
      backTab.addEventListener("click", () => { aside(false); if (drawerEl) drawerEl.dataset.kept = "1"; });
      $("map").append(backTab);
    }
    backTab.hidden = !on;
    // (The map follows the pane as it slides, and once it's still, the rest: then. And the
    // table's header put where it's now to be, as after a scroll: rows.js.)
    const side = $("side"), done = () => { side.removeEventListener("transitionend", done); clearTimeout(t); map.resize(); side.dispatchEvent(new Event("scroll")); then?.(); };
    side.addEventListener("transitionend", done);
    const t = setTimeout(done, 400);
  }
  function unpick() {
    if (document.body.classList.contains("drawn")) aside(false);
    if (picked < 0 && (!drawerEl || drawerEl.hidden)) return;
    picked = -1;
    delete drawerEl.dataset.kept; // (Next time, the query steps aside again.)
    drawerEl.hidden = true;
    drawerEl.replaceChildren();
    light(-1, true);
  }
  function drawer(i, at) {
    // (Or a layer's of its own, drawLayers: not in the table.)
    const { columns, rows, drawn, from = 0, layer = null } = shown.layers.find((l) => i >= l.from && i < l.from + l.rows.length) || shown;
    const of = rows[i - from];
    const box = el("table", "pop");
    // (A value's links clickable, as in the map's popups: a website, a Wikidata item.)
    const linked = (key, v) => {
      const d = td(key, v), parts = typeof v === "string" && !d.querySelector("a") ? tagLinks(key, v) : [];
      if (parts.some((p) => p.href)) d.replaceChildren(...parts.map(({ text, href }) => (href ? Object.assign(el("a", "", text), { href, target: "_blank", rel: "noopener" }) : text)));
      return d;
    };
    const row = (th, d, cls) => { const tr = el("tr", cls); tr.append(th, d); box.append(tr); return tr; };
    if (layer && !columns.includes("layer")) row(el("th", "", "layer"), el("td", "", layer));
    columns.forEach((c, k) => {
      if (k === drawn) return;
      // (A JSON object, as tags are, not GeoJSON: a row for each of its keys, under the column's name, which fold.)
      const o = jsonObject(of[k]);
      if (!o) return row(el("th", "", c), linked(c, of[k]));
      const keys = Object.keys(o).sort();
      const n = `${keys.length} key${keys.length === 1 ? "" : "s"}`;
      if (!keys.length) return row(el("th", "", c), el("td", "pop-n", "none"));
      const fold = Object.assign(el("button", "link pop-fold", `${n} ▾`), { type: "button" });
      fold.setAttribute("aria-expanded", "true");
      row(el("th", "", c), el("td", "pop-n")).lastChild.append(fold);
      const subs = keys.map((key) => row(el("th", "pop-key", key), linked(key, typeof o[key] === "string" ? o[key] : JSON.stringify(o[key])), "pop-sub"));
      fold.addEventListener("click", () => {
        const open = fold.getAttribute("aria-expanded") !== "true";
        fold.setAttribute("aria-expanded", String(open));
        fold.textContent = `${n} ${open ? "▾" : "▸"}`;
        subs.forEach((tr) => (tr.hidden = !open));
      });
    });
    const close = Object.assign(el("button", "drawer-close", "×"), { type: "button", title: "Close (Esc)" });
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", unpick);
    const scroll = el("div", "drawer-scroll");
    scroll.append(box);
    if (!drawerEl) $("map").append((drawerEl = el("aside", "drawer")));
    drawerEl.replaceChildren(close, scroll);
    drawerEl.hidden = false;
    picked = i;
    light(i, true);
    // (Where it was clicked under the drawer: the map moved so it's in the middle of what's left.)
    const clear = () => {
    const d = drawerEl.getBoundingClientRect(), m = map.getContainer().getBoundingClientRect();
    // (The map's buttons and credits moved out from under it: css/sql.css.)
    map.getContainer().style.setProperty("--drawer-w", `${d.width}px`);
    map.getContainer().style.setProperty("--drawer-h", `${d.height}px`);
    const beside = d.height > m.height * 0.8;
    const pt = map.project(at), [px, py] = [pt.x + m.left, pt.y + m.top];
    if (beside && px > d.left - 24) map.panBy([px - (m.left + (d.left - m.left) / 2), 0], { duration: 200 });
    else if (!beside && py > d.top - 24) map.panBy([0, py - (m.top + (d.top - m.top) / 2)], { duration: 200 });
    else if (px < m.left + 24) map.panBy([px - (m.left + (d.left - m.left) / 2), 0], { duration: 200 });
    };
    if (wide() && !document.body.classList.contains("drawn") && !drawerEl.dataset.kept) aside(true, clear);
    else clear();
    shownTable?.pick(layer ? -1 : i);
  }
  const cell = (v) => (typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(5) : v ?? "");
  // A cell, as a td: an OSM id (w45, in any column) a link to it
  // on openstreetmap.org.
  // A value that's a JSON object (a row's tags, say), not GeoJSON: it, else null.
  const jsonObject = (v) => {
    if (typeof v !== "string" || v[0] !== "{" || v.startsWith('{"type":"')) return null;
    try { const o = JSON.parse(v); return o && typeof o === "object" && !Array.isArray(o) ? o : null; } catch { return null; }
  };
  const td = (column, v, cls, outline = null) => {
    // (A GeoJSON value, or any long text, a relation's members say: cut short, more of it on
    // hover; the downloads have it whole. The browser lays out a cell's whole text, hidden or
    // not, on one line, and a huge shape's is many MB.)
    const geo = typeof v === "string" && v.startsWith('{"type":"'), long = geo || (typeof v === "string" && v.length > 200);
    // (NULL: said, dimmed, so a row of them isn't a row of nothing; "" stays empty.)
    if (v == null) return el("td", cls ? `${cls} null` : "null", "NULL");
    const d = el("td", long ? "geo" : cls, long && v.length > 200 ? `${v.slice(0, 200)}…` : cell(v)), url = osmUrl(v);
    if (long) d.title = v.length > 2000 ? `${v.slice(0, 2000)}…` : v;
    if (outline) d.title = `An outline, to within ${outline.metres} m: the whole shape is read when the map is zoomed in, and for the downloads.\n${d.title}`;
    if (url) d.replaceChildren(Object.assign(el("a", "", v), { href: url, target: "_blank", rel: "noopener" }));
    const web = !url && !long && webLink(v);
    if (web) d.replaceChildren(Object.assign(el("a", "", web.text), { href: web.href, target: "_blank", rel: "noopener noreferrer", title: web.title }));
    return d;
  };

  // A query's reads: their count and bytes, and of those the browser's cache answered
  // (cached), once each has settled (open: those yet to). done: called as the last settles.
  const newReads = () => ({ requests: 0, bytes: 0, cached: 0, open: new Set(), done: null });
  let reads = newReads();
  const readsOf = new Map();
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || "", textContent: text ?? "" });
  const kb = (b) => (b < 10240 ? `${(b / 1024).toFixed(1)} kB` : `${Math.round(b / 1024)} kB`);
  // The requests, as the reader says them: started, then their headers (bytes: the log,
  // and the query's count), then settled (live, from the network, or cached, the
  // browser's cache's). The page's total, on the drawer's bar.
  const total = { n: 0, b: 0 };
  const logRows = new Map();
  const mbOf = (b) => (b < 1048576 ? kb(b) : `${(b / 1048576).toFixed(1)} MB`);
  const showStats = () => { $("log-sum").textContent = `· ${total.n} · ${mbOf(total.b)}`; };
  // The requests' drawer: shut unless opened (and so on the next visit, as LOG_OPEN says).
  const logOpen = (on) => {
    $("log").classList.toggle("open", on); $("log-body").hidden = !on; $("log-open").setAttribute("aria-expanded", String(on));
    try { on ? localStorage.setItem(LOG_OPEN, "1") : localStorage.removeItem(LOG_OPEN); } catch {}
  };
  let wasOpen = false; try { wasOpen = localStorage.getItem(LOG_OPEN) === "1"; } catch {}
  logOpen(wasOpen);
  $("log-open").addEventListener("click", () => logOpen(!$("log").classList.contains("open")));
  reader.onmessage = ({ data: m }) => {
    if (m.error) { $("status").textContent = `The index: ${m.error}`; gone(m.error); }
    if (m.settled) {
      const s = m.settled;
      if (!s.failed) { total.n++; total.b += s.bytes; }
      const td = logRows.get(s.id);
      if (td && s.cached) td.textContent += " (cached)";
      logRows.delete(s.id);
      const q = readsOf.get(s.id);
      readsOf.delete(s.id);
      if (q) {
        if (s.cached && !s.failed) q.cached += s.bytes;
        q.open.delete(s.id);
        if (!q.open.size) q.done?.();
      }
      showStats();
    }
    if (!m.request) return;
    const r = m.request;
    reads.requests++; reads.bytes += r.bytes;
    reads.open.add(r.id); readsOf.set(r.id, reads);
    for (const id of readsOf.keys()) if (readsOf.size > 5000) readsOf.delete(id); else break;
    const tr = document.createElement("tr"), read = el("td", "n", kb(r.bytes));
    tr.append(el("td", "", r.url.replace(/^.*\/([^/]+\/[^/?]+)(\?.*)?$/, "$1")), el("td", "", r.range.replace("bytes=", "")), read, el("td", "n", `${Math.round(r.ms)} ms`));
    logRows.set(r.id, read);
    for (const id of logRows.keys()) if (logRows.size > 500) logRows.delete(id); else break;
    $("reqs").prepend(tr);
  };

  let ready = 0, asked = 0;
  const go = () => { if (++ready === 2) { busy(false); $("run-label").textContent = "Run"; location.hash === "#bench" ? bench() : $("sql").value.trim() && run(); } };
  reader.addEventListener("message", ({ data: m }) => { if (m.ready) { showProvenance(m); go(); } });
  // Each query's answer, by id; one at a time (each waits for the one before).
  const waiting = new Map();
  db.onmessage = ({ data: m }) => {
    if (m.ready) return go();
    waiting.get(m.id)?.({ ...m, reads });
    waiting.delete(m.id);
  };
  // (outlines: a huge shape only handed back may be its outline, the answer's `coarse` says which.)
  let before = Promise.resolve();
  const query = (sql, budget, bind, outlines = false) => ask({ sql, budget, bind, outlines });
  function ask(what) {
    const r = before.then(() => {
      reads = newReads();
      const id = ++asked;
      db.postMessage({ id, ...what });
      return new Promise((resolve) => waiting.set(id, resolve));
    });
    before = r;
    return r;
  }
  // Whole shapes, by id, for outlines.js: asked for by the map or a download, not by the query,
  // so not held to its budget; but in the status's bytes.
  let wholeReads = 0;
  async function readWhole(ids) {
    const to = told;
    wholeReads++;
    try {
      const m = await ask({ wholes: ids });
      if (to) { to.reads.push(m.reads); m.reads.done = () => to.say(); to.say(); }
      if (m.error) throw new Error(m.error);
      return new Map(m.rows);
    } finally { wholeReads--; }
  }
  const ms = (t) => `${Math.round(t)} ms`;
  const split = ({ indexMs, handoverMs, sqliteMs }) => `index ${ms(indexMs)}${handoverMs === undefined ? "" : `, handing over ${ms(handoverMs)}`}, SQLite ${ms(sqliteMs)}`;

  // Its named parameters (:place): a box each, under the query; what's typed, kept by
  // name while the query changes (and in a link). Enter in one runs it.
  const values = new Map();
  let shownParams = "";
  function showParams() {
    const names = paramsOf($("sql").value);
    if (names.join() === shownParams) return;
    shownParams = names.join();
    $("params").replaceChildren(...names.map((n) => {
      if (isViewport(n)) { const l = el("label", "", n); l.append(el("span", "viewport", "the map's view")); return l; }
      const l = el("label", "", n), i = el("input");
      i.value = values.get(n) ?? "";
      i.setAttribute("aria-label", `parameter ${n}`);
      i.addEventListener("input", () => values.set(n, i.value));
      i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (!$("run").disabled) run(); } });
      l.append(i);
      return l;
    }));
  }
  const bindings = () => { const names = paramsOf($("sql").value); return names.length ? Object.fromEntries(names.map((n) => [n, isViewport(n) ? viewportShape(viewNow()) : valueOf(values.get(n))])) : undefined; };
  // A link's hash: the query, its parameters' values, and its budget if not the default
  // ("#sql=…&:place=Ontario&budget=50").
  function linkHash() {
    const mb = Number($("budget").value);
    const ps = paramsOf($("sql").value).filter((n) => isViewport(n) || values.get(n)).map((n) => [n, isViewport(n) ? viewportText(viewNow()) : values.get(n)]);
    return linkHashOf([["sql", $("sql").value], ...ps, ...(mb > 0 && mb !== BUDGET ? [["budget", String(mb)]] : [])]);
  }
  // The result's status line, said again as more is known: { reads, say, cut, note }.
  let told = null;
  function note(text) { if (told) { told.note = text; told.say(); } }
  // Beside it, what went wrong with whole shapes (null: nothing now).
  function problem(text) {
    $("downloads").querySelector(".err")?.remove();
    if (text) $("downloads").append(el("span", "err", ` · ${text}`));
  }
  // The status line, and its details, a line each (shown or not as the reader chose: Details).
  let detailLines = [];
  // A run's bytes for its status: "1.9 MB read", and once its reads have settled, if the
  // browser's cache answered any, how much came over the network: "(26 kB fresh)".
  // ("(all cached)" when none did.)
  const readText = (r) => `${mbOf(r.bytes)} read${r.cached && !r.open.size ? (r.cached >= r.bytes ? " (all cached)" : ` (${mbOf(r.bytes - r.cached)} fresh)`) : ""}`;
  function status(head, lines = []) {
    $("status").textContent = head;
    $("status").title = head;
    detailLines = lines;
    $("details").replaceChildren(...lines.map((l) => el("li", "", l)));
    $("more").hidden = !lines.length;
    $("details").hidden = !lines.length || $("more").getAttribute("aria-expanded") !== "true";
    $("downloads").replaceChildren();
  }
  $("more").addEventListener("click", () => {
    const open = $("more").getAttribute("aria-expanded") !== "true";
    $("more").setAttribute("aria-expanded", String(open));
    $("more").textContent = open ? "Hide details" : "Details";
    $("details").hidden = !open;
  });
  // Run, while a query runs (or the page starts): off, its spinner turning. (The spinner
  // keeps its room when hidden: the button doesn't change size.)
  function busy(on) { $("run").disabled = on; $("run").classList.toggle("busy", on); }
  // While a query runs, Run is Stop: its reads, and those it would make, fail (reader.js
  // stopped), and the query ends as stopped. (SQLite's own work between reads isn't cut.)
  let stopping = false;
  function stop() {
    if (!running || stopping) return;
    stopping = true;
    $("run").disabled = true;
    $("run-label").textContent = "Stopping…";
    reader.postMessage({ stop: true });
  }
  // What may surprise in the answer (the engine's notes), a line each over the rows.
  function noted(lines) { $("notes").textContent = lines.join("\n"); $("notes").hidden = !lines.length; }
  async function run() {
    if (running) return;
    // (@place and $place: not taken, so said rather than run with them NULL.)
    const stray = strayParamsOf($("sql").value);
    if (stray.length) {
      status("Error");
      $("out").replaceChildren(el("p", "err", `${stray.join(", ")}: parameters are written with a colon, as :place.`));
      return;
    }
    running = true; stopping = false;
    // (Whole shapes still being read for the last result, or its layers: not waited for.)
    if (wholeReads || layering) reader.postMessage({ stop: true });
    told = null;
    $("run").classList.add("busy");
    $("run-label").textContent = "Stop";
    status("Running…", detailLines);
    noted([]);
    // (The last run's error, gone: it's running again. Its rows stay till the new ones.)
    $("out").querySelector(":scope > .err")?.remove();
    const mb = Number($("budget").value);
    // (The query in the address: a link to it.)
    history.replaceState(null, "", linkHash());
    const sql = $("sql").value;
    const bind = bindings();
    const m = await query(sql, mb > 0 ? mb * 1048576 : undefined, bind, true);
    // (The run's own numbers, unrounded, for a benchmark to read: tools/bench/ours.mjs.)
    window.lastRun = { rows: m.rows?.length ?? 0, ms: m.ms, bytes: m.reads.bytes, requests: m.reads.requests, error: m.error || null };
    const wasStopped = stopping;
    running = stopping = false;
    busy(false);
    $("run-label").textContent = "Run";
    if (wasStopped && m.error) {
      status(`Stopped · ${(m.ms / 1000).toFixed(1)} s · ${readText(m.reads)}`);
      $("out").replaceChildren();
      return;
    }
    // (The Rust engine says the rows each gave, the JS one the areas it read.)
    const much = (x) => (x.rows !== undefined ? `${x.rows.toLocaleString()} row${x.rows === 1 ? "" : "s"}` : `${x.read < x.areas ? `${x.read} of ` : ""}${x.areas} ${x.unit || "area"}${x.areas === 1 ? "" : x.unit === "box" ? "es" : "s"}`);
    // Details: what each table read, a line each (where, and the place within() took), then the time's split.
    const read = (m.scans || []).map((x) => `${x.table} ${x.key}${x.via === "addrall" || x.via === "addrcell" || x.via === "addrst" ? ` (${x.via})` : ""}: ${much(x)}${x.places?.length ? `, in ${x.places.join(" and ")}` : ""}${x.crossing?.length ? `, crossing ${x.crossing.join(" and ")}` : ""}${x.times > 1 ? `, ${x.times.toLocaleString()} times` : ""}${x.held ? " (from memory)" : ""}`);
    // (And what its bytes went on, where huge shapes were some of them.)
    const lines = [...new Set(read), ...readLines(m.shapes, m.reads.bytes, mbOf), `${ms(m.ms)}: ${split(m.timing)}`];
    // The status: one line (rows, time, bytes); the rest under Details.
    const all = [m.reads], sum = (of) => all.reduce((n, r) => n + of(r), 0);
    const head = () => `${m.error ? (/^over budget/.test(m.error) ? "Over budget" : "Error") : `${m.rows.length} row${m.rows.length === 1 ? "" : "s"}`} · ${(m.ms / 1000).toFixed(1)} s · ${readText({ bytes: sum((r) => r.bytes), cached: sum((r) => r.cached), open: { size: sum((r) => r.open.size) } })}`;
    status(head(), lines);
    const mine = told = { reads: all, cut: null, layers: null, note: null, say() { if (told === mine) $("status").textContent = $("status").title = [head(), mine.cut, mine.layers, mine.note].filter(Boolean).join(" · "); } };
    // (A read that settles after the answer: the line again, with what was fresh, if it's still this run's.)
    if (m.reads.open.size) m.reads.done = () => mine.say();
    if (m.error) {
      gone(m.error);
      const p = el("p", "err", m.error.replace(/^over budget: /, ""));
      // Over budget: a button to run it again with ten times as much, or, where the reader
      // said what it needs (#579), at least that and a half again (rounded up).
      if (/^over budget/.test(m.error)) {
        const need = /needs at least ([\d.]+) (kB|MB)/.exec(m.error);
        const needMB = need ? Math.ceil(1.5 * Number(need[1]) / (need[2] === "kB" ? 1024 : 1)) : 0;
        const more = Math.max(+(Number($("budget").value) * 10).toPrecision(3), needMB);
        const b = el("button", "", `Run with ${more} MB`);
        b.addEventListener("click", () => { $("budget").value = more; run(); });
        // (Not of the whole planet's, but one with a limit: that much more isn't enough.)
        if (!/reads the whole planet/.test(m.error) || /With the limit/.test(m.error)) p.append(b);
      }
      // (And where the help says more.)
      const page = helpFor(m.error, $("sql").value);
      if (page) {
        const b = el("button", "link help-link", `Help: ${page[1]} →`);
        b.type = "button";
        helpButton(b, page[0]);
        p.append(" ", b);
      }
      $("out").replaceChildren(p);
      // (The rows before are still on the map, and may have been moved about meanwhile.)
      wholeInView();
      return;
    }
    // (A query of the map's view leaves the map where it is: the next run, the same view.)
    const keepView = paramsOf(sql).some(isViewport);
    noted(m.notes || []);
    show(m.columns, m.rows, { keepView, coarse: m.coarse, metres: m.metres });
    await drawLayers(layerQueries(sql), { bind, keepView, budget: mb > 0 ? mb * 1048576 : Infinity });
    wholeInView();
  }
  // The query's layer_… CTEs (ctes.js), drawn under its rows, which are shown already: each
  // asked by itself, in what's left of the budget (what the query read is had, and free) and of
  // the rows the map draws. One that can't be: the status says so. Another run: no more of them.
  async function drawLayers(layers, { bind, keepView, budget }) {
    const mine = told, to = shown, said = [];
    const say = (text) => { mine.layers = text; mine.say(); };
    if (!layers.length) return;
    layering++;
    try {
      for (const { name, sql } of layers) {
        say([...said, `reading ${name}…`].join(" · "));
        const left = Math.max(1, budget - mine.reads.reduce((n, r) => n + r.bytes, 0));
        const m = await query(sql, Number.isFinite(left) ? left : undefined, bind);
        if (told !== mine) return;
        mine.reads.push(m.reads);
        if (m.reads.open.size) m.reads.done = () => mine.say();
        if (m.error) { said.push(`${name} not drawn: ${m.error.replace(/^over budget: .*/s, "over budget")}`); continue; }
        const from = to.rows.length + to.layers.reduce((n, l) => n + l.rows.length, 0);
        const room = Math.max(0, MAP_MAX - from);
        const l = { layer: name, from, columns: m.columns, rows: m.rows, drawn: shapeColumn(m.columns, m.rows) };
        const { colors, legend } = coloursOf(m.columns, m.rows, { name, taken: to.taken });
        l.features = featuresOf(l, colors, room);
        for (const f of l.features) if (isBare(l.columns, l.rows[f.properties.row - from], l.drawn)) f.properties._bare = true;
        l.legend = legend;
        to.taken.push(...legend.map((x) => x.color));
        to.layers.push(l);
        if (!l.features.length) said.push(`${name}: nothing to draw`);
        else if (m.rows.length > room) said.push(`${name}: its first ${room.toLocaleString("en")}`);
      }
    } finally { layering--; }
    say(said.join(" · ") || null);
    // (The status is cut short where it's long: each under Details as well.)
    detailLines.push(...said);
    $("details").append(...said.map((l) => el("li", "", l)));
    draw(to);
    if (!keepView && !to.features.length) fit(to.layers.flatMap((l) => l.features));
  }

  // The benchmark (#bench): queries of different shapes, each run twice (first: what
  // this page hasn't read yet is read; again: all from what's read), with where the
  // second run's time went. As a table, and as Markdown to paste (tools/sqlbench.mjs
  // prints it). Its budget: 200 MB.
  async function bench() {
    busy(true);
    const out = [];
    const md = ["| Query | Rows | Read | First | Again | Again: index | handing over | SQLite |", "|---|---|---|---|---|---|---|---|"];
    for (const [label, sql] of BENCH) {
      $("status").textContent = `Benchmark: ${label}…`;
      const first = await query(sql, 200 * 1048576);
      const again = await query(sql, 200 * 1048576);
      const t = again.timing;
      const row = [label, first.error ? `error: ${first.error}` : String(first.rows.length), kb(first.reads.bytes), ms(first.ms), ms(again.ms), ms(t.indexMs), ms(t.handoverMs), ms(t.sqliteMs)];
      out.push(row);
      md.push(`| ${row.join(" | ")} |`);
      table(["Query", "Rows", "Read", "First", "Again", "Again: index", "handing over", "SQLite"], out);
    }
    $("out").append(el("pre", "md", md.join("\n")));
    $("status").textContent = `Benchmark done: ${navigator.userAgent.match(/(Firefox|Chrome|Safari)\/[\d.]+/)?.[0] ?? "this browser"}, ${navigator.hardwareConcurrency} cores.`;
    busy(false);
    window.benchDone = md.join("\n");
  }
  function table(columns, rows) {
    const t = document.createElement("table");
    const head = document.createElement("tr");
    head.append(...columns.map((c) => el("th", "", c)));
    t.append(head);
    for (const row of rows) { const tr = document.createElement("tr"); tr.append(...row.map((v, i) => el("td", i ? "n" : "", v))); t.append(tr); }
    $("out").replaceChildren(t);
  }

  function show(columns, rows, { keepView = false, coarse = [], metres = 0 } = {}) {
    const mine = outlined = coarse.length ? outlinesOf(rows, coarse, metres, { read: readWhole, filled: (cells) => { if (outlined === mine) filled(cells); } }) : null;
    const cellOf = (i, k) => td(columns[k], rows[i][k], typeof rows[i][k] === "number" ? "n" : "", mine?.of(i, k) && mine);
    // Whole shapes come: in the table and on the map.
    function filled(cells) {
      for (const { row, col } of cells) shownTable.row(row)?.children[col]?.replaceWith(cellOf(row, col));
      const now = new Set(cells.filter((c) => c.col === drawn).map((c) => c.row));
      let n = 0;
      for (const f of onMap.features) {
        if (f.properties["@coarse"] === undefined || !now.has(f.properties.row)) continue;
        f.geometry = JSON.parse(rows[f.properties.row][drawn]);
        delete f.properties["@coarse"];
        n++;
      }
      // (A big result's: moreInView sends those in view, now or when they are. Else all again.)
      if (n && !detail) map.getSource("rows")?.setData(forMap(onMap));
      if (n) moreInView();
      if (n && lit >= 0) light(lit, true);
      problem(null);
    }
    // Every row (rows.js: of many, those in view drawn), scrolled with the side, or on a
    // phone in a box of its own (sql.css): whichever scrolls, else the page.
    const scrolls = (e) => e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY !== "visible";
    shownTable = rowsTable(columns, rows, { cell: (c, v, k, i) => cellOf(i, k), scroller: () => [$("out"), $("side")].find(scrolls) || null });
    const t = shownTable.table;
    // (Hovering a row picks out its shape on the map.)
    t.addEventListener("mouseover", (e) => { const tr = e.target.closest("tr[data-i]"); light(tr ? Number(tr.dataset.i) : -1); });
    t.addEventListener("mouseleave", () => light(-1));
    // Copy for Sheets (#1341): all its rows as a table, and a new sheet to paste it into. (The
    // sheet once it's copied: a page behind another may not. A browser that won't open it then:
    // the link says where.)
    const copyForSheets = () => {
      const a = Object.assign(el("a", "", "Copy for Sheets"), { href: "#", title: "Copies the whole result, links and all, and opens a new Google Sheet to paste it into. It pastes into Excel or LibreOffice, too." });
      const said = el("span", "copied");
      a.addEventListener("click", async (e) => {
        e.preventDefault();
        said.replaceChildren();
        try {
          const { html, text, out } = toSheets(columns, rows, (i, k) => !!mine?.of(i, k));
          await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
          said.append(" · Copied: paste it into ", Object.assign(el("a", "", "a new sheet"), { href: SHEET, target: "_blank", rel: "noopener" }), out ? ` (${out.toLocaleString("en")} long value${out > 1 ? "s" : ""} left out: the CSV has them)` : "");
          window.open(SHEET, "_blank", "noopener");
        } catch (e) { said.append(` · not copied: ${e.message}`); }
      });
      const both = el("span");
      both.append(a, said);
      return both;
    };
    // Downloads: all its rows, as CSV, and as GeoJSON if it has shapes.
    const down = $("downloads");
    down.replaceChildren("· ");
    const save = (label, name, type, text) => {
      const a = el("a", "", label);
      a.href = "#";
      let busy = false;
      a.addEventListener("click", async (e) => {
        e.preventDefault();
        if (busy) return;
        // (Whole shapes, always: those that came as outlines read first. None, not a file of outlines, if they can't be.)
        if (mine?.left) {
          busy = true;
          a.textContent = `${label} (reading whole shapes…)`;
          problem(null);
          let failed = null;
          try { await mine.whole(); } catch (e) { failed = e; }
          busy = false;
          a.textContent = label;
          // (Another query was run meanwhile.)
          if (!a.isConnected) return;
          if (failed) return problem(`no ${label}: the whole shapes couldn't be read (${failed.message})`);
        }
        const u = URL.createObjectURL(new Blob([text()], { type }));
        Object.assign(document.createElement("a"), { href: u, download: name }).click();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
      });
      return a;
    };
    down.append(save("CSV", "query.csv", "text/csv", () => toCSV(columns, rows)));
    if (shapeColumn(columns, rows) >= 0 || (columns.includes("lon") && columns.includes("lat"))) down.append(" · ", save("GeoJSON", "query.geojson", "application/geo+json", () => JSON.stringify(toGeoJSON(columns, rows))));
    if (window.ClipboardItem && navigator.clipboard?.write) down.append(" · ", copyForSheets());
    if (!rows.length) down.replaceChildren();
    $("out").replaceChildren(t);
    shownTable.start();
    // On the map: the first column of GeoJSON shapes (shape before geom: a feature's own
    // over its point), else lon and lat. Each its row's (row: its index), the first MAP_MAX.
    const drawn = shapeColumn(columns, rows);
    const { colors, legend } = coloursOf(columns, rows);
    const features = featuresOf({ columns, rows, drawn }, colors, MAP_MAX);
    // (taken: the colours its layers aren't given.)
    shown = { columns, rows, drawn, features, legend, layers: [], taken: features.length ? [...new Set(colors)] : [] };
    // (Rows the map left out: said, on the status line.)
    if (features.length && mapCut(rows.length)) { told.cut = mapCut(rows.length); told.say(); }
    for (const f of features) { const id = mine?.of(f.properties.row, drawn); if (id) Object.assign(f.properties, { "@coarse": metres, "@type": id[0], "@id": id.slice(1) }); }
    unpick(); // (the last result's)
    light(-1, true);
    draw(shown);
    if (!keepView) fit(features);
  }
  // (A colour the browser can't read: the default, on the map and in the legend alike.)
  function coloursOf(columns, rows, of) {
    const css = (c) => (CSS.supports("color", c) ? c : DEFAULT);
    const { colors, legend } = layerColors(columns, rows, of);
    return { colors: colors.map(css), legend: legend.map((l) => ({ ...l, color: css(l.color) })) };
  }
  // A result's shapes, or a layer's, of its first `most` rows, each its row's (from: its first's index).
  function featuresOf({ columns, rows, drawn, from = 0 }, colors, most) {
    const geo = (v) => typeof v === "string" && v.startsWith('{"type":"');
    const [x, y] = [columns.indexOf("lon"), columns.indexOf("lat")];
    const features = [];
    const knobs = rowKnobs(columns, rows);
    rows.slice(0, most).forEach((r, i) => {
      let g = null;
      if (drawn >= 0 && geo(r[drawn])) { try { g = JSON.parse(r[drawn]); } catch {} }
      else if (drawn < 0 && x >= 0 && y >= 0 && r[x] != null && r[y] != null) g = { type: "Point", coordinates: [r[x], r[y]] };
      if (g?.coordinates) features.push({ type: "Feature", properties: { row: from + i, _colour: colors[i], ...(knobs.opacity[i] != null && { _op: knobs.opacity[i] }), ...(knobs.size[i] != null && { _size: knobs.size[i] }), ...(knobs.label[i] != null && { _text: knobs.label[i] }) }, geometry: g });
    });
    return features;
  }
  // The rows' shapes on the map, over their layers'.
  function draw({ columns, features: own, legend, layers }) {
    const under = layers.flatMap((l) => l.features), features = [...under, ...own];
    // The legend: each layer's colour and name, where the rows have a layer column and shapes;
    // and beside layers of the query's own, the rows', if they have one colour.
    const plain = under.length && !columns.includes("color") && !columns.includes("colour") ? [{ name: "results", color: DEFAULT }] : [];
    const entries = [...(!own.length ? [] : legend.length ? legend : plain), ...layers.flatMap((l) => (l.features.length ? l.legend : []))];
    const key = $("legend");
    key.replaceChildren(...entries.map(({ name, color: c }) => { const li = el("li", "", name); const dot = el("span", "swatch"); dot.style.background = c; li.prepend(dot); return li; }));
    key.hidden = !key.children.length;
    onMap = { type: "FeatureCollection", features };
    map.getSource("rows")?.setData(forMap(onMap));
    dots = tinyDots(onMap);
    map.getSource("dots")?.setData(dots);
    // (Its points: as density when zoomed out, if there are many close together. And its shapes
    // too small to see, a museum's building: dots, as points are.)
    const pts = [];
    for (const f of features) { const g = f.geometry; if (g.type === "Point") pts.push(g.coordinates); else if (g.type === "MultiPoint" && g.coordinates.length) pts.push(g.coordinates[0]); }
    const coloured = features.some((f) => f.properties._colour !== DEFAULT), sized = features.some((f) => f.properties._size != null);
    shownDensity = [coloured && sized ? null : denseZoomOf(pts, dots.features), coloured];
    density(...shownDensity);
    map.getSource("heat")?.setData(heatOf());
  }
  function fit(features) {
    if (!features.length) return;
    const b = new maplibregl.LngLatBounds();
    const walk = (c) => (typeof c[0] === "number" ? b.extend(c) : c.forEach(walk));
    for (const f of features) walk(f.geometry.coordinates);
    map.fitBounds(b, { padding: 60, maxZoom: 15, duration: 0 });
  }

  // An example, in the box with its budget and parameters, and run (or, still starting,
  // run once started: go() runs the box's query).
  function load({ sql, budget: mb = BUDGET, params: ps = {} }) {
    $("sql").value = sql; $("budget").value = mb;
    for (const [k, v] of Object.entries(ps)) if (!(isViewport(k) && viewTo(v))) values.set(k, v);
    shownParams = null; showParams();
    if (!$("run").disabled) run();
  }
  tryIt = load;
  // The strip (strip.js): a card per example, which loads and runs it; the box's, while
  // it is one, marked. × shrinks it to small pictures; "Examples" grows it again. Typing a
  // query of one's own, or opening the help, shrinks it too (a card's click, or panning the
  // map, doesn't): and it stays so, as ×'s.
  const cards = STRIP.map((x) => {
    const ex = EXAMPLES.find((e) => e.label === x.label);
    const b = el("button", "strip-card", "");
    b.type = "button"; b.title = x.label;
    const img = document.createElement("img");
    img.src = thumbOf(ex); img.alt = ""; img.width = 120; img.height = 70;
    b.append(img, el("span", "strip-name", x.name));
    b.addEventListener("click", () => { load(ex); mark(); });
    return b;
  });
  $("strip-cards").replaceChildren(...cards);
  const mark = () => { const i = stripIndex($("sql").value, EXAMPLES); cards.forEach((c, j) => (j === i ? c.setAttribute("aria-current", "true") : c.removeAttribute("aria-current"))); };
  const shrink = (on) => {
    $("strip").classList.toggle("shrunk", on); $("strip-open").setAttribute("aria-expanded", String(!on));
    try { on ? localStorage.setItem(SHRUNK, "1") : localStorage.removeItem(SHRUNK); } catch {}
  };
  let shrunk = false; try { shrunk = localStorage.getItem(SHRUNK) === "1"; } catch {}
  shrink(shrunk);
  leftStrip = () => { if (!$("strip").classList.contains("shrunk")) shrink(true); };
  $("strip-x").addEventListener("click", () => shrink(true));
  $("strip-open").addEventListener("click", () => shrink(!$("strip").classList.contains("shrunk")));
  $("sql").addEventListener("input", () => { showParams(); mark(); leftStrip(); });
  $("run").addEventListener("click", () => (running ? stop() : run()));
  for (const box of ["sql", "budget"]) $(box).addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!$("run").disabled) run(); } });
  const hash = location.hash === "#bench" ? new URLSearchParams() : new URLSearchParams(location.hash.slice(1));
  // A visit with no query of its own: an empty box, nothing run (but the benchmark's, which
  // has the strip's first, as load() has it).
  if (hash.get("sql")) {
    $("sql").value = hash.get("sql");
    for (const [k, v] of hash) if (!(isViewport(k) && viewTo(v)) && /^:/.test(k)) values.set(k, v);
    showParams();
    if (Number(hash.get("budget")) > 0) $("budget").value = hash.get("budget");
  } else if (location.hash === "#bench") load(EXAMPLES.find((e) => e.label === STRIP[0].label));
  mark();
  // Copy link: this query's (run or not), with its budget.
  $("copy").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}${location.search}${linkHash()}`;
    try { await navigator.clipboard.writeText(url); $("copy").textContent = "Copied"; } catch { prompt("The link:", url); }
    setTimeout(() => ($("copy").textContent = "Copy link"), 1500);
  });
}

// The data's provenance, at the header's right: "data as of 23 Dec 2026 · 7ac9876", its date
// the OSM planet's (the name index's source), the commit linked to GitHub; hovering the date,
// its revision and whole timestamp, and the builds read.
function showProvenance({ source, built }) {
  const box = $("prov");
  if (!source?.timestamp) return;
  const at = new Date(source.timestamp);
  const date = Object.assign(document.createElement("span"), { textContent: `data as of ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}` });
  const name = (u) => String(u).replace(/\/+$/, "").split("/").pop();
  date.title = [`OpenStreetMap revision ${source.revision}`, `${source.timestamp.replace("T", " ").replace(/:\d\d(\.\d+)?Z$/, "")} UTC`, `build ${name(GOBLIN_URL)}, names ${name(NAMES_URL)}`].join("\n");
  // (With ?latest: up to when its edits are, and the full build's date for the rest.)
  if (latest) {
    const edits = Object.assign(document.createElement("span"), { textContent: `edits up to ${whenOf(latest.to)}`, title: "Routes, borders and whole rivers are as of the full build." });
    date.textContent = `routes and borders ${date.textContent.slice("data ".length)}`;
    box.classList.add("edits");
    box.replaceChildren(edits, " · ", date);
  } else box.replaceChildren(...(noLatest ? [Object.assign(document.createElement("span"), { textContent: "couldn't get the latest edits", title: noLatest }), " · "] : []), date);
  if (built?.commit) {
    const a = Object.assign(document.createElement("a"), { href: `https://github.com/furflehq/website/commit/${built.commit}`, textContent: built.commit.slice(0, 7), target: "_blank", rel: "noopener" });
    a.title = "The commit this data was built from";
    box.append(" · ", a);
  }
}
