// SPDX-License-Identifier: AGPL-3.0-only
// osmfiddle (#423, a prototype): code on the left, run against the planet (js/osm/index.js)
// in a worker (./runner.js); what it shows and returns on the map on the right, and below
// as a log and a table. The code is the page's link (#code=…, compressed; or #js=…): a shared one
// waits for Run, so code from a link never runs unread.

import { EXAMPLES } from "./examples.js";
import { makeEditor } from "./editor.js";
import { DEFAULTS } from "../osm/index.js";

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
// The builds, as the map's ?goblin= and ?names= name them.
const name = (k) => (/^[a-z0-9-]+$/.test(params.get(k) || "") ? params.get(k) : null);
const builds = { sidecar: name("goblin") || DEFAULTS.sidecar, names: params.get("names") === "none" ? null : name("names") || DEFAULTS.names };
const COLORS = ["#d1495b", "#2a7de1", "#edae49", "#00798c", "#7b4fa0", "#5c946e"];
const BASEMAP = "https://tiles.openfreemap.org/styles/positron";

const charts = $("#charts"), inputs = $("#inputs"), out = $("#log"), table = $("#table"), status = $("#status");

// ---------- the code in the link ----------
const toB64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const squeeze = async (text) => toB64(new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()));
const unsqueeze = async (s) => new Response(new Blob([fromB64(s)]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
// The inputs' values too, as they are in their boxes: "&in=" and JSON.
async function share() {
  for (const box of inputs.querySelectorAll("input")) typed.set(box.getAttribute("aria-label"), box.value);
  const values = typed.size ? `&in=${encodeURIComponent(JSON.stringify(Object.fromEntries(typed)))}` : "";
  history.replaceState(null, "", `${location.pathname}${location.search}#code=${await squeeze(editor.value)}${values}`);
  await navigator.clipboard?.writeText(location.href).catch(() => {});
  say("Link copied: the code is in it.");
}

// ---------- the map ----------
const map = new maplibregl.Map({ container: "map", style: BASEMAP, center: [-80.5, 43.45], zoom: 9 });
map.addControl(new maplibregl.NavigationControl(), "top-right");
const ready = new Promise((r) => map.on("load", r));
let shown = [];
const LAYERS = ["fill", "line", "edge", "circle", "label"];
function clearMap() {
  for (const id of shown) for (const l of LAYERS) if (map.getLayer(`${id}-${l}`)) map.removeLayer(`${id}-${l}`);
  for (const id of shown) if (map.getSource(id)) map.removeSource(id);
  shown = [];
  $("#legend").replaceChildren();
}
// A sequential ramp for colorBy: light to dark, one hue.
const RAMP = ["#e8f1fb", "#9cc3ee", "#4f95dd", "#1f62b0", "#0b3a73"];
async function draw(fc, { name, color, colorBy, label } = {}) {
  await ready;
  const id = `r${shown.length}`;
  shown.push(id);
  const c = color || COLORS[(shown.length - 1) % COLORS.length];
  let paint = c, range = "";
  if (colorBy) {
    const vals = fc.features.map((f) => +f.properties?.[colorBy]).filter(Number.isFinite);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    // Each feature's colour, worked out here, so the style reads one known key.
    const step = (v) => (hi > lo && Number.isFinite(v) ? RAMP[Math.round(((v - lo) / (hi - lo)) * (RAMP.length - 1))] : RAMP[2]);
    fc = { ...fc, features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, _colour: step(+f.properties?.[colorBy]) } })) };
    paint = ["get", "_colour"];
    if (vals.length) range = ` · ${lo}–${hi}`;
  }
  if (label) fc = { ...fc, features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, _text: String(f.properties?.[label] ?? "") } })) };
  map.addSource(id, { type: "geojson", data: fc });
  map.addLayer({ id: `${id}-fill`, type: "fill", source: id, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": paint, "fill-opacity": colorBy ? 0.75 : fc.features.length > 300 ? 0.55 : 0.35 } });
  // Lines drawn as lines; areas' edges thin (a grid of them is a picture, not a mesh).
  map.addLayer({ id: `${id}-line`, type: "line", source: id, filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": paint, "line-width": 2.5 } });
  map.addLayer({ id: `${id}-edge`, type: "line", source: id, filter: ["==", ["geometry-type"], "Polygon"], paint: { "line-color": colorBy ? "#fff" : c, "line-width": colorBy || fc.features.length > 300 ? 0.4 : 1.5, "line-opacity": 0.8 } });
  map.addLayer({ id: `${id}-circle`, type: "circle", source: id, filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": paint, "circle-radius": label ? 9 : 5, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
  if (label) map.addLayer({ id: `${id}-label`, type: "symbol", source: id, filter: ["==", ["geometry-type"], "Point"], layout: { "text-field": ["get", "_text"], "text-font": ["Noto Sans Bold"], "text-size": 11, "text-allow-overlap": true, "icon-allow-overlap": true }, paint: { "text-color": "#fff" } });
  for (const l of ["fill", "line", "circle"]) {
    map.on("click", `${id}-${l}`, (e) => {
      const p = e.features[0].properties;
      const rows = Object.entries(p).filter(([k]) => !k.startsWith("@")).slice(0, 14).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("");
      new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(e.lngLat).setHTML(`<table class="pop">${rows}</table>`).addTo(map);
    });
  }
  $("#legend").append(el("div", {}, el("span", { class: "swatch", style: `background:${colorBy ? `linear-gradient(90deg, ${RAMP[0]}, ${RAMP[4]})` : c}` }), `${name || (colorBy ? `by ${colorBy}` : "result")} · ${fc.features.length}${range}`));
  return fc;
}
function fit(fcs) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c) => (typeof c[0] === "number" ? ((w = Math.min(w, c[0])), (e = Math.max(e, c[0])), (s = Math.min(s, c[1])), (n = Math.max(n, c[1]))) : c.forEach(walk));
  for (const fc of fcs) for (const f of fc.features) if (f.geometry?.coordinates) walk(f.geometry.coordinates);
  if (Number.isFinite(w)) map.fitBounds([[w, s], [e, n]], { padding: 40, maxZoom: 16, duration: 0 });
}

// ---------- the log and the table ----------
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids);
  return e;
}
const say = (t, cls = "") => { out.append(el("div", { class: `line ${cls}` }, t)); out.scrollTop = out.scrollHeight; };
function showTable(rows) {
  table.replaceChildren();
  if (!rows.length) return;
  // Its columns: name first, what ops worked out (_…), then the commonest others.
  const count = new Map();
  for (const r of rows) for (const k of Object.keys(r)) if (!k.startsWith("@")) count.set(k, (count.get(k) || 0) + 1);
  const keys = [...count.keys()].sort((a, b) => (a === "name" ? -1 : b === "name" ? 1 : a.startsWith("_") !== b.startsWith("_") ? (a.startsWith("_") ? -1 : 1) : count.get(b) - count.get(a))).slice(0, 8);
  table.append(el("thead", {}, el("tr", {}, ...keys.map((k) => el("th", {}, k)))), el("tbody", {}, ...rows.slice(0, 200).map((r) => el("tr", {}, ...keys.map((k) => el("td", {}, typeof r[k] === "object" ? JSON.stringify(r[k]) : String(r[k] ?? "")))))));
  if (rows.length > 200) table.append(el("caption", {}, `the first 200 of ${rows.length}`));
}

// ---------- inputs and charts ----------
// What's been typed in each input (by its label), kept from run to run of the same code.
const typed = new Map();
function addInput({ label, value }) {
  const box = el("input", { type: "text", "aria-label": label, size: String(Math.min(48, Math.max(12, String(value ?? "").length + 2))) });
  box.value = String(value ?? "");
  box.addEventListener("keydown", (e) => { if (e.key === "Enter") { typed.set(label, box.value); run(); } });
  inputs.append(el("label", {}, el("span", {}, label), box));
}
// Horizontal bars, one hue, each with its value; the longest is the scale, or `max`.
function addChart({ title, color, max: scale, rows }) {
  const max = scale || Math.max(...rows.map(([, v]) => Math.abs(v))) || 1;
  const fmt = (v) => (Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
  charts.append(el("figure", { class: "chart" },
    ...(title ? [el("figcaption", {}, title)] : []),
    ...rows.map(([l, v]) => el("div", { class: "bar", title: `${l}: ${fmt(v)}` },
      el("span", { class: "k" }, l),
      el("span", { class: "t" }, el("span", { class: "f", style: `width:${(Math.abs(v) / max) * 100}%;${color ? `background:${color}` : ""}` })),
      el("span", { class: "v" }, fmt(v))))));
}

// ---------- running ----------
// One worker for run after run, so the tiles it has read and unpacked stay read (a rerun
// with a new input is quick); Stop ends it, and the next run starts another.
let worker = null, running = false;
function stop() {
  worker?.terminate();
  worker = null;
  if (running) say("Stopped.", "muted");
  setRunning(false);
}
const setRunning = (on) => { running = on; $("#run").disabled = on; $("#stop").disabled = !on; status.textContent = on ? "Running…" : ""; };
async function run() {
  if (running) stop();
  clearMap();
  out.replaceChildren();
  table.replaceChildren();
  charts.replaceChildren();
  inputs.replaceChildren();
  worker ||= new Worker(new URL("./runner.js", import.meta.url), { type: "module" });
  const drawn = [];
  setRunning(true);
  worker.onmessage = async ({ data: m }) => {
    if (m.log) say(m.log.join(" "));
    if (m.progress) status.textContent = `Reading: ${m.progress}`;
    if (m.show) drawn.push(await draw(m.show.data, m.show));
    if (m.input) addInput(m.input);
    if (m.chart) addChart(m.chart);
    if (m.error) { say(m.error.message, "error"); setRunning(false); }
    if (m.done) {
      const r = m.done.result;
      if (r.features) { if (!m.done.shown) drawn.push(await draw(r.features, { name: "result" })); showTable(r.features.features.map((f) => f.properties || {})); say(`→ ${r.features.features.length} features`); }
      else if (r.rows) { showTable(r.rows); say(`→ ${r.rows.length} rows`); }
      else if (r.value !== undefined) say(`→ ${JSON.stringify(r.value, null, 1)}`, "value");
      if (!r.features && !r.rows && drawn.at(-1)) showTable(drawn.at(-1).features.map((f) => f.properties || {}));
      fit(drawn);
      say(`${(m.done.ms / 1000).toFixed(1)} s`, "muted");
      setRunning(false);
    }
  };
  worker.onerror = (e) => { say(`runner: ${e.message || "failed"}`, "error"); worker?.terminate(); worker = null; setRunning(false); };
  worker.postMessage({ code: editor.value, builds, inputs: Object.fromEntries(typed) });
}

// ---------- the page ----------
const editor = await makeEditor($("#code"), { onRun: () => run() });
const pick = $("#examples");
pick.append(...EXAMPLES.map((x, i) => el("option", { value: String(i) }, x.name)));
pick.addEventListener("change", () => { typed.clear(); editor.value = EXAMPLES[+pick.value].code; history.replaceState(null, "", location.pathname + location.search); });
$("#run").addEventListener("click", run);
$("#stop").addEventListener("click", stop);
$("#share").addEventListener("click", share);
$("#builds").textContent = `${builds.sidecar}${builds.names ? ` · ${builds.names}` : ""}`;

// #code=… is Share's (compressed); #js=… is the code as it is, URL-encoded, for links
// another agent writes (fiddle-api.md).
const linked = /^#(code|js)=([^&]+)(?:&in=(.+))?$/.exec(location.hash);
if (linked) {
  try { for (const [k, v] of Object.entries(JSON.parse(decodeURIComponent(linked[3] || "{}")))) typed.set(k, String(v)); } catch {}
  const read = linked[1] === "js" ? async (s) => decodeURIComponent(s) : unsqueeze;
  editor.value = await read(linked[2]).catch(() => "// couldn't read the code in this link");
  say("Code from a link: read it, then Run (Ctrl+Enter).", "muted");
} else {
  editor.value = EXAMPLES[0].code;
  run();
}
