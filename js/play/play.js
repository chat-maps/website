// SPDX-License-Identifier: AGPL-3.0-only
// play.html: a program beside what it does. The program runs in sandbox.js's frame; its words are
// done here: rows from the SQL engine, a map, lines and questions.
import "../pages/provenance.js";
import { openSql } from "./sql.js";
import { start } from "./sandbox.js";
import { featuresOf, boxOf, boxRound, isShape } from "./shapes.js";
import { packed, unpacked } from "./link.js";
import { PROGRAMS, WORDS } from "./programs.js";
import { osmUrl } from "../sqlpage/cells.js";

const MB = 1048576;
const QUERY = 10 * MB, RUN = 50 * MB; // (the most one query, and one run of a program, may read)
const LINES = 200, ROWS = 200; // (said lines kept, and a table's rows shown)
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? "", className: cls ?? "" });

let map = null, mapReady = null, basemap = [], drawn = [], tapped = null, running = null, engine = null;

// The map, made when a program first wants one.
function wantMap() {
  $("map").hidden = false;
  mapReady ||= new Promise((ok) => {
    map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/positron", center: [-80.52, 43.46], zoom: 10, attributionControl: { customAttribution: "<a href=\"https://maplibre.org/\">MapLibre</a>" } });
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    map.on("load", () => {
      basemap = map.getStyle().layers.map((l) => [l.id, l.layout?.visibility ?? "visible"]);
      const color = ["to-color", ["get", "color"], "#2563eb"], is = (...t) => ["in", ["geometry-type"], ["literal", t]];
      map.addSource("rows", { type: "geojson", data: featuresOf([]), attribution: "Data from <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\">OpenStreetMap</a>" });
      map.addLayer({ id: "blank", type: "background", layout: { visibility: "none" }, paint: { "background-color": "#fff" } });
      map.addLayer({ id: "fill", type: "fill", source: "rows", filter: is("Polygon", "MultiPolygon"), paint: { "fill-color": color, "fill-opacity": 0.25 } });
      map.addLayer({ id: "line", type: "line", source: "rows", filter: ["!", is("Point", "MultiPoint")], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-width": ["get", "width"] } });
      map.addLayer({ id: "dot", type: "circle", source: "rows", filter: is("Point", "MultiPoint"), paint: { "circle-radius": 6, "circle-color": color, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      map.addLayer({ id: "label", type: "symbol", source: "rows", filter: ["has", "label"], layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-offset": [0, 1.2] }, paint: { "text-halo-color": "#fff", "text-halo-width": 1.5 } });
      ok();
    });
    map.on("click", (e) => {
      if (!tapped) return;
      const near = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
      const hit = map.queryRenderedFeatures(near, { layers: ["dot", "line"] })[0] || map.queryRenderedFeatures(e.point, { layers: ["fill"] })[0];
      const then = tapped;
      tapped = null;
      map.getCanvas().style.cursor = "";
      then({ point: { type: "Point", coordinates: [e.lngLat.lng, e.lngLat.lat] }, row: hit ? drawn[hit.properties.row] ?? null : null });
    });
  });
  map.resize();
  return mapReady;
}
function line(node) {
  $("said").append(node);
  while ($("said").children.length > LINES) $("said").firstChild.remove();
  $("screen").scrollTop = $("screen").scrollHeight;
}
// (An OSM id: a link to it.)
function cell(v) {
  const url = osmUrl(v);
  if (!url) return el("td", v && typeof v === "object" ? JSON.stringify(v).slice(0, 200) : v);
  const td = el("td");
  td.append(Object.assign(el("a", v), { href: url, target: "_blank", rel: "noopener" }));
  return td;
}
const status = (what) => { $("status").textContent = what; };

// What the words do, for one run. (Their arguments come from the program: anything.)
function wordsOf(run) {
  let read = 0;
  return {
    async sql(text, values) {
      status(`Reading… · ${(read / MB).toFixed(1)} MB read`);
      const { rows, bytes } = await engine.query(String(text), values, () => {
        if (read >= RUN) throw new Error(`this program has read ${RUN / MB} MB, the most one run may`);
        return Math.min(QUERY, RUN - read);
      }, () => running === run);
      read += bytes;
      if (running === run) status(`Running · ${(read / MB).toFixed(1)} MB read`);
      return rows;
    },
    say(text) { line(el("p", String(text))); },
    table(rows) {
      const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r && typeof r === "object").slice(0, ROWS);
      const columns = [...new Set(list.flatMap(Object.keys))].filter((c) => !["color", "width", "label"].includes(c) && !list.some((r) => isShape(r[c])));
      const t = el("table"), head = el("tr");
      head.append(...columns.map((c) => el("th", c)));
      t.append(head, ...list.map((r) => { const tr = el("tr"); tr.append(...columns.map((c) => cell(r[c]))); return tr; }));
      const box = el("div", "", "rows");
      box.append(t);
      line(box);
    },
    ask(question, answer) {
      return new Promise((ok) => {
        const box = $("asked"), done = (v) => { box.replaceChildren(); ok(v); };
        box.replaceChildren(...(question ? [el("p", String(question))] : []));
        if (Array.isArray(answer)) {
          for (const a of answer) {
            const b = el("button", a && typeof a === "object" ? a.name ?? a.label ?? "?" : String(a));
            b.type = "button";
            b.addEventListener("click", () => done(a));
            box.append(b);
          }
        } else {
          const i = el("input"), b = el("button", "OK"), number = typeof answer === "number";
          i.value = String(answer ?? "");
          if (number) i.type = "number", i.step = "any";
          i.setAttribute("aria-label", String(question || "Answer"));
          const send = () => done(number ? Number(i.value) : i.value);
          i.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
          b.addEventListener("click", send);
          box.append(i, b);
          i.focus();
          i.select();
        }
        $("screen").scrollTop = $("screen").scrollHeight;
      });
    },
    async map(rows, how) {
      how = how && typeof how === "object" ? how : {};
      const fc = featuresOf(rows, how);
      await wantMap();
      if (running !== run) return;
      drawn = Array.isArray(rows) ? rows : [rows];
      map.setLayoutProperty("blank", "visibility", how.blank ? "visible" : "none");
      for (const [id, was] of basemap) map.setLayoutProperty(id, "visibility", how.blank ? "none" : was);
      map.getSource("rows").setData(fc);
      const box = isShape(how.at) && how.at.type === "Point" ? boxRound(how.at, Number(how.metres) || 1000) : boxOf(fc.features.map((f) => f.geometry));
      if (box) map.fitBounds([box.slice(0, 2), box.slice(2)], { padding: how.at ? 0 : 40, maxZoom: 16, duration: 0 });
    },
    async click() {
      await wantMap();
      map.getCanvas().style.cursor = "crosshair";
      return new Promise((ok) => { tapped = ok; });
    },
    here: () => new Promise((ok, no) => {
      if (!navigator.geolocation) return no(new Error("this browser can't say where it is"));
      navigator.geolocation.getCurrentPosition(({ coords: c }) => ok({ type: "Point", coordinates: [c.longitude, c.latitude] }), () => no(new Error("where you are wasn't given")), { timeout: 20000 });
    }),
  };
}

function ended(what) {
  running = null;
  tapped = null;
  if (map) map.getCanvas().style.cursor = "";
  $("asked").replaceChildren();
  $("run").textContent = "Run";
  status($("status").textContent.replace(/^[^·]*/, `${what} `).trim());
}
function run() {
  if (running) { running.stop(); ended("Stopped"); }
  $("said").replaceChildren();
  $("map").hidden = true;
  document.body.classList.remove("coding");
  flipped();
  status("Running");
  $("run").textContent = "Stop";
  const me = { stop() {} };
  running = me;
  me.stop = start($("source").value, {
    words: wordsOf(me),
    done: () => ended("Done"),
    failed: (message, at) => { ended("Error"); line(el("p", `${at ? `Line ${at}: ` : ""}${message}`, "err")); },
  }).stop;
}
const flipped = () => { $("flip").textContent = document.body.classList.contains("coding") ? "App" : "Code"; };

$("run").addEventListener("click", () => { if (running) { running.stop(); ended("Stopped"); } else run(); });
$("flip").addEventListener("click", () => { document.body.classList.toggle("coding"); flipped(); if (map && !$("map").hidden) map.resize(); });
$("source").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); run(); }
});
$("source").addEventListener("input", () => { $("programs").value = "own"; });
$("copy").addEventListener("click", async () => {
  const url = `${location.origin}${location.pathname}#code=${await packed($("source").value)}`;
  history.replaceState(null, "", url);
  try { await navigator.clipboard.writeText(url); $("copy").textContent = "Copied"; } catch { prompt("The link:", url); }
  setTimeout(() => ($("copy").textContent = "Copy link"), 1500);
});
$("programs").append(...PROGRAMS.map((p, i) => Object.assign(el("option", p.name), { value: i })), Object.assign(el("option", "Your own"), { value: "own", hidden: true }));
$("programs").addEventListener("change", () => {
  $("source").value = PROGRAMS[$("programs").value].code;
  history.replaceState(null, "", location.pathname);
  if (engine) run();
});
$("wordlist").append(...WORDS.flatMap(([w, what]) => [el("dt", w), el("dd", what)]));

const linked = /^#code=(.+)/.exec(location.hash)?.[1];
let wrong = null;
$("source").value = PROGRAMS[0].code;
if (linked) {
  try { $("source").value = await unpacked(linked); $("programs").value = "own"; } catch (e) { wrong = e.message; }
}
if (!crossOriginIsolated) status("This browser can't run the SQL engine here (the page needs to be cross-origin isolated).");
else {
  engine = openSql();
  $("run").disabled = false;
  $("run").textContent = "Run";
  engine.ready.catch((e) => status(e.message));
  if (wrong) line(el("p", wrong, "err"));
  else run();
}
