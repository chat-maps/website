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
const PANES = ["chat", "layers", "pins"];

let state = "peek";
let pane = "chat";
let built = null; // the sheet's own elements
let theMap = null;
const homes = new Map(); // moved element -> [parent, next sibling] on wide screens

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

/** Whether the sheet layout is in use. */
export const isNarrow = () => NARROW.matches;

/** Open the sheet at a pane ("chat", "layers", "pins"), at least half high. */
export function showPane(name) {
  if (!NARROW.matches) return;
  pane = name;
  setState(state === "peek" ? "half" : state);
}

function setState(s) {
  state = s;
  for (const x of STATES) document.body.classList.toggle(`sheet-${x}`, x === s);
  for (const [name, p] of Object.entries(built.panes)) p.hidden = name !== pane;
  for (const [name, b] of Object.entries(built.tabs)) b.setAttribute("aria-selected", String(name === pane));
  if (pane === "chat") scrollChat();
  padMap();
}

// The map centres and fits areas in the part the sheet leaves showing.
function padMap() {
  if (!theMap) return;
  requestAnimationFrame(() => {
    const bottom = NARROW.matches ? Math.min($("#panel").offsetHeight, innerHeight * 0.6) : 0;
    // Set at once: an animated change is cut short by the next fit to an area.
    if (theMap.getPadding().bottom !== bottom) theMap.setPadding({ top: 0, left: 0, right: 0, bottom });
  });
}

// The panes' box is what scrolls (each pane is as tall as its content).
const scrollChat = () => requestAnimationFrame(() => { const box = built?.box; if (box && pane === "chat") box.scrollTop = box.scrollHeight; });

function build() {
  const tabs = Object.fromEntries(PANES.map((name) => [name, el("button", { class: "sheet-tab", role: "tab", onclick: () => { pane = name; setState(state === "peek" ? "half" : state); } }, name[0].toUpperCase() + name.slice(1))]));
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
    move($("#pincards"), built.panes.pins);
    $("#stage").append(built.chip);
    // A new map opens on the chat, for its welcome and examples.
    setState(document.querySelector("#log .msg.user") ? state : "half");
  } else if (built.handle.isConnected) {
    for (const node of [built.handle, built.last, built.nav, built.box, built.chip]) node.remove();
    for (const node of [...homes.keys()].reverse()) moveHome(node);
    for (const x of STATES) document.body.classList.remove(`sheet-${x}`);
    padMap();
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
  const layers = document.querySelectorAll("#legendrows li.layer").length;
  const title = $("#title");
  built.chip.textContent = `${title.value || title.placeholder}${layers ? ` · ${layers} layer${layers > 1 ? "s" : ""}` : ""} ▾`;
}

// Drag the handle or the tab bar: the sheet follows, then settles at the nearest height.
function setupDrag() {
  let start = null;
  const panel = $("#panel");
  const heights = () => {
    const peek = panel.querySelector("#chat").offsetHeight + built.handle.offsetHeight + (built.last.hidden ? 0 : built.last.offsetHeight) + 12;
    return { peek, half: innerHeight * 0.55, full: innerHeight - 40 };
  };
  const down = (e) => {
    if (!NARROW.matches || e.target.closest("button:not(.sheet-tab):not(.sheet-last), input, textarea, select, a")) return;
    start = { y: e.clientY, h: panel.offsetHeight, moved: false, tab: e.target.closest(".sheet-tab") };
  };
  const moveTo = (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    if (Math.abs(dy) < 6 && !start.moved) return;
    start.moved = true;
    panel.style.height = `${Math.max(80, Math.min(innerHeight - 40, start.h - dy))}px`;
  };
  const up = () => {
    if (!start) return;
    const { moved, tab } = start;
    start = null;
    if (!moved) {
      if (!tab) setState(state === "peek" ? "half" : "peek"); // a tap on the handle
      return;
    }
    const h = panel.offsetHeight;
    panel.style.height = "";
    const hs = heights();
    setState(STATES.reduce((best, s) => (Math.abs(hs[s] - h) < Math.abs(hs[best] - h) ? s : best), "peek"));
  };
  for (const target of [built.handle, built.nav, built.last]) target.addEventListener("pointerdown", down);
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
  theMap = map;
  built = build();
  setupDrag();
  layout(map);
  NARROW.addEventListener("change", () => layout(map));
  // The sheet's height, for the map's own controls (scale, attribution) to sit above it.
  new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-h", `${NARROW.matches ? $("#panel").offsetHeight : 0}px`)).observe($("#panel"));
  // The on-screen keyboard (iOS keeps the page's height and overlays it): lift the sheet over it.
  const vv = globalThis.visualViewport;
  vv?.addEventListener("resize", () => document.documentElement.style.setProperty("--kb", `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`));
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
