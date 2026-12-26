// Phones (narrow screens): the map fills the screen, and the panel becomes
// a sheet over its bottom, at one of three heights:
// - peek: the chat box, with the last message above it;
// - half and full: tabs for the chat, the layers (the legend) and the pins.
// Drag the sheet's top to resize it; tap it to open or close. The same
// elements as on wide screens are moved into the sheet (and back when the
// screen widens), so their event handlers carry on as they are.

const NARROW = matchMedia("(max-width: 760px)");
const $ = (s) => document.querySelector(s);
const STATES = ["peek", "half", "full"];
const PANES = ["chat", "layers", "pins", "here"];
const LABELS = { here: "What’s here" };

let state = "peek";
let pane = "chat";
let built = null; // the sheet's own elements
const homes = new Map(); // moved element -> [parent, next sibling] on wide screens

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

/** Whether the sheet layout is in use. */
export const isNarrow = () => NARROW.matches;

/** Open the sheet at a pane ("chat", "layers", "pins", "here"), at least half high. */
export function showPane(name) {
  if (!NARROW.matches) return;
  pane = name;
  setState(state === "peek" ? "half" : state);
}

// Change state; the sheet slides from the height it has now (or was dragged
// to) to the new one. The peeking height depends on its content, so it is
// measured, with the transition off, and kept in --peek-h.
function setState(s) {
  const panel = $("#panel");
  const from = panel.offsetHeight;
  state = s;
  panel.classList.add("sheet-still");
  for (const x of STATES) document.body.classList.toggle(`sheet-${x}`, x === s);
  for (const [name, p] of Object.entries(built.panes)) p.hidden = name !== pane;
  for (const [name, b] of Object.entries(built.tabs)) b.setAttribute("aria-selected", String(name === pane));
  if (s === "peek") measurePeek();
  panel.style.height = `${from}px`;
  void panel.offsetHeight; // the start of the slide
  panel.classList.remove("sheet-still");
  panel.style.height = "";
  if (pane === "chat") scrollChat();
}

// The peeking sheet's natural height (call with the sheet-peek class on).
function measurePeek() {
  const panel = $("#panel");
  panel.style.height = "auto";
  document.documentElement.style.setProperty("--peek-h", `${panel.offsetHeight}px`);
  panel.style.height = "";
}

/**
 * How much of the map's bottom the sheet covers (0 on wide screens), for
 * fitting areas and centring points in the part that shows.
 */
export const sheetCover = () => (NARROW.matches ? Math.min($("#panel").offsetHeight, innerHeight * 0.6) : 0);

// The panes' box is what scrolls (each pane is as tall as its content).
const scrollChat = () => requestAnimationFrame(() => { const box = built?.box; if (box && pane === "chat") box.scrollTop = box.scrollHeight; });

function build() {
  const tabs = Object.fromEntries(PANES.map((name) => [name, el("button", { class: "sheet-tab", role: "tab", onclick: () => { pane = name; setState(state === "peek" ? "half" : state); } }, LABELS[name] || name[0].toUpperCase() + name.slice(1))]));
  const panes = Object.fromEntries(PANES.map((name) => [name, el("div", { class: "sheet-pane", role: "tabpanel" })]));
  const handle = el("div", { class: "sheet-handle", "aria-label": "Drag to resize; tap to open or close", role: "button" });
  const last = el("button", { class: "sheet-last", onclick: () => showPane("chat") });
  const nav = el("nav", { class: "sheet-tabs", role: "tablist" }, ...Object.values(tabs));
  const chip = el("button", { id: "legendchip", onclick: () => showPane("layers") });
  return { tabs, panes, handle, last, nav, chip, box: el("div", { class: "sheet-panes" }, ...Object.values(panes)) };
}

// Move `node` into `parent` (remembering where it lived), or back home.
function move(node, parent) {
  if (!homes.has(node)) homes.set(node, [node.parentNode, node.nextSibling]);
  parent.append(node);
}
function moveHome(node) {
  const [parent, next] = homes.get(node) || [];
  if (parent) parent.insertBefore(node, next && next.parentNode === parent ? next : null);
}

function layout(map) {
  const narrow = NARROW.matches;
  document.body.classList.toggle("narrow", narrow);
  const panel = $("#panel");
  if (narrow) {
    const bar = panel.querySelector(".bar");
    panel.prepend(built.handle);
    bar.prepend(built.nav);
    built.handle.after(built.last);
    bar.after(built.box);
    move($("#log"), built.panes.chat);
    move($("#examples"), built.panes.chat);
    move($("#devtools"), built.panes.chat);
    move($("#legend"), built.panes.layers);
    move($("#layerinfo"), built.panes.layers);
    move($("#pincards"), built.panes.pins);
    move($("#herecard"), built.panes.here);
    $("#stage").append(built.chip);
    // A new map opens on the chat, for its welcome and examples.
    setState(document.querySelector("#log .msg.user") ? state : "half");
  } else if (built.handle.isConnected) {
    for (const node of [built.handle, built.last, built.nav, built.box, built.chip]) node.remove();
    for (const node of [...homes.keys()].reverse()) moveHome(node);
    for (const x of STATES) document.body.classList.remove(`sheet-${x}`);
  }
  refresh();
  map?.resize();
}

/** Bring the sheet's summaries up to date: the last message, the pins count, the legend chip. */
export function refresh() {
  if (!NARROW.matches) return;
  const msgs = document.querySelectorAll("#log .msg:not(.choicebox)");
  const lastMsg = msgs[msgs.length - 1];
  built.last.textContent = lastMsg ? lastMsg.textContent : "";
  built.last.hidden = !lastMsg;
  const pins = document.querySelectorAll("#pincards .pincard").length;
  built.tabs.pins.textContent = pins ? `Pins ${pins}` : "Pins";
  // (What's here: only while there's something looked up.)
  built.tabs.here.hidden = $("#herecard").hidden;
  if (built.tabs.here.hidden && pane === "here") { pane = "chat"; setState(state); }
  if (state === "peek") { const panel = $("#panel"); panel.classList.add("sheet-still"); measurePeek(); void panel.offsetHeight; panel.classList.remove("sheet-still"); }
  const layers = document.querySelectorAll("#legendrows li.layer").length;
  const title = $("#title");
  built.chip.textContent = `${title.value || title.placeholder}${layers ? ` · ${layers} layer${layers > 1 ? "s" : ""}` : ""} ▾`;
}

// Drag the handle, the tab bar or the last message: the sheet follows the
// finger, then settles at the nearest height, or, after a flick, at the next
// height in the flick's direction. A tap on the handle opens or closes it.
function setupDrag() {
  let start = null;
  const panel = $("#panel");
  const heights = () => ({ peek: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--peek-h")) || 120, half: innerHeight * 0.55, full: innerHeight - 40 });
  const down = (e) => {
    if (start || !NARROW.matches || e.button > 0 || e.target.closest("button:not(.sheet-tab):not(.sheet-last), input, textarea, select, a")) return;
    start = { id: e.pointerId, el: e.currentTarget, y: e.clientY, h: panel.offsetHeight, moved: false, onHandle: e.currentTarget === built.handle, track: [[e.timeStamp, e.clientY]] };
  };
  const moveTo = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.y;
    if (!start.moved) {
      if (Math.abs(dy) < 6) return;
      start.moved = true;
      panel.classList.add("sheet-still");
      start.el.setPointerCapture?.(e.pointerId); // keep following when the finger leaves the bar
    }
    start.track.push([e.timeStamp, e.clientY]);
    while (start.track.length > 2 && e.timeStamp - start.track[0][0] > 100) start.track.shift();
    panel.style.height = `${Math.max(60, Math.min(innerHeight - 40, start.h - dy))}px`;
  };
  const up = (e) => {
    if (!start || e.pointerId !== start.id) return;
    const { moved, onHandle, track } = start;
    start = null;
    if (!moved) {
      if (onHandle && e.type === "pointerup") setState(state === "peek" ? "half" : "peek");
      return;
    }
    // The drag is not also a tap on the tab or message it started on.
    const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
    addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", swallow, { capture: true }), 400);
    panel.classList.remove("sheet-still");
    const h = panel.offsetHeight;
    const hs = heights();
    const [[t0, y0]] = track;
    const v = (e.clientY - y0) / Math.max(1, e.timeStamp - t0); // px/ms, down is positive
    const byHeight = [...STATES].sort((a, b) => hs[a] - hs[b]);
    let to;
    if (v < -0.3) to = byHeight.find((s) => hs[s] > h + 1) || "full";
    else if (v > 0.3) to = [...byHeight].reverse().find((s) => hs[s] < h - 1) || "peek";
    else to = byHeight.reduce((best, s) => (Math.abs(hs[s] - h) < Math.abs(hs[best] - h) ? s : best));
    setState(to);
  };
  for (const target of [built.handle, $("#panel .bar"), built.last]) target.addEventListener("pointerdown", down);
  addEventListener("pointermove", moveTo);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);
}

/**
 * Set up the sheet for narrow screens (and keep it right as the screen
 * changes width).
 * @param {maplibregl.Map} map
 */
export function setupSheet(map) {
  built = build();
  setupDrag();
  layout(map);
  NARROW.addEventListener("change", () => layout(map));
  addEventListener("resize", refresh); // the peeking height, as text rewraps
  // The sheet's height, for the map's own controls (scale, attribution) to sit above it.
  new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-h", `${NARROW.matches ? $("#panel").offsetHeight : 0}px`)).observe($("#panel"));
  // The on-screen keyboard (iOS keeps the page's height and overlays it): lift the sheet over it.
  // (Android's shrinks the page instead, map.html's interactive-widget=resizes-content, so the
  // sheet sits on it with --kb 0: lifted by these, it was left short of it on a phone, #1077.)
  const vv = globalThis.visualViewport;
  // (scroll too: the browser may slide the view down to the box typed in after it shrinks.)
  const aboveKeyboard = () => document.documentElement.style.setProperty("--kb", `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`);
  for (const type of ["resize", "scroll"]) vv?.addEventListener(type, aboveKeyboard);
  // New messages: the last one shows on the peeking sheet; choices to pick open the chat.
  new MutationObserver((records) => {
    refresh();
    if (!NARROW.matches) return;
    if (records.some((r) => [...r.addedNodes].some((n) => n.classList?.contains("choicebox")))) showPane("chat");
    if (pane === "chat") scrollChat();
  }).observe($("#log"), { childList: true });
  // MapLibre shows its attribution open at first; on a phone, fold it to its "i".
  map.once("load", () => NARROW.matches && document.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));
}
