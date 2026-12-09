// Session log: a plain-text record of what happened in this tab (chat
// messages, how each was read, the resulting map spec, layer fetches
// and errors), for copying into a bug report. Kept in memory only.

const MAX_ENTRIES = 1000;
const MAX_TEXT = 20000;

const entries = [];
const context = {};
let started = new Date();

const clip = (s) => {
  s = String(s);
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + `… [${s.length - MAX_TEXT} more chars]` : s;
};

/** Record an event. `text` may be multi-line. */
export function logEvent(kind, text) {
  entries.push({ t: new Date(), kind, text: clip(text) });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

/** Set a header fact (page, browser, ...), shown once at the top. */
export function setContext(key, value) {
  context[key] = value;
}

/** Log uncaught errors and unhandled promise rejections. */
export function captureErrors(target = globalThis) {
  target.addEventListener?.("error", (e) => logEvent("error", e.error?.stack || e.message));
  target.addEventListener?.("unhandledrejection", (e) => logEvent("error", e.reason?.stack || String(e.reason)));
}

const time = (d) => d.toISOString().slice(11, 23);

/**
 * The whole log as text.
 * @param {object} [extra]  final state to append, e.g. { spec }
 */
export function formatLog(extra = {}) {
  const lines = ["# chat-map session log", `started: ${started.toISOString()}`, `exported: ${new Date().toISOString()}`];
  for (const [k, v] of Object.entries(context)) lines.push(`${k}: ${v}`);
  lines.push("");
  for (const e of entries) {
    const [first, ...rest] = e.text.split("\n");
    lines.push(`[${time(e.t)}] ${e.kind}: ${first}`);
    for (const r of rest) lines.push(`    ${r}`);
  }
  for (const [k, v] of Object.entries(extra)) {
    lines.push("", `## final ${k}`, typeof v === "string" ? v : JSON.stringify(v, null, 1));
  }
  return lines.join("\n");
}

/** Entries as plain objects, for saving across reloads. */
export function snapshotLog() {
  return entries.map((e) => ({ t: e.t.toISOString(), kind: e.kind, text: e.text }));
}

/** Put saved entries back (before any new ones), marking the reload. */
export function restoreLog(saved) {
  const old = (saved || [])
    .filter((e) => e && typeof e.text === "string")
    .map((e) => ({ t: new Date(e.t), kind: String(e.kind), text: e.text }));
  if (!old.length) return;
  if (old[0].t < started) started = old[0].t; // the map's log began then
  entries.unshift(...old, { t: new Date(), kind: "app", text: "--- page reloaded; earlier entries restored ---" });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
}

/** Drop the entries (a new map), and with context: true the header too (tests). */
export function clearLog({ context: all = true } = {}) {
  entries.length = 0;
  started = new Date();
  if (all) for (const k of Object.keys(context)) delete context[k];
}
