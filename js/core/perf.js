// SPDX-License-Identifier: AGPL-3.0-only
// ?perf=1: where a message's time went, shown in the chat after the ⏱ line.
// Requests (the page's and its workers'), grouped by what they're for, with when
// each group started and finished; the stretches with no request in flight (time
// spent computing or drawing), and how much of each the page's main thread was
// busy with long tasks (50 ms or more). Times are seconds from Enter (or page load).

const hasLocation = typeof location !== "undefined";
export const PERF = hasLocation && new URLSearchParams(location.search).has("perf");

const origin = () => performance.timeOrigin;

/** This realm's requests since `since` (ms since the epoch), as plain objects. */
export function requestsSince(since) {
  return performance.getEntriesByType("resource")
    .map((e) => ({
      url: e.name,
      start: origin() + e.startTime,
      end: origin() + e.responseEnd,
      ttfb: e.responseStart > 0 && e.requestStart > 0 ? e.responseStart - e.requestStart : null,
      bytes: e.transferSize || e.encodedBodySize || 0,
      cached: e.transferSize === 0 && e.encodedBodySize > 0,
    }))
    .filter((r) => r.end >= since);
}

// Long tasks on this thread (only the page reports them).
const longTasks = [];
if (PERF && typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push({ start: origin() + e.startTime, end: origin() + e.startTime + e.duration });
  }).observe({ type: "longtask", buffered: true });
}
if (PERF) performance.setResourceTimingBufferSize?.(20000);

// Moments the app marks (perfMark): a layer ready on the map, the edge check done.
// One after the report was shown goes to `late` (the chat), as a line of its own.
const marks = [];
let shown = null; // { t0, t1, late }
const now = () => origin() + performance.now();
export function perfMark(what) {
  if (!PERF) return;
  const t = now();
  marks.push({ t, what });
  if (shown && t > shown.t1 && t >= shown.t0) shown.late(`perf: ${what} at ${((t - shown.t0) / 1000).toFixed(2)} s (after the map settled)`);
}

// Workers' requests: each source is an async (since) => requests.
const sources = new Set();
export const addRequestSource = (fn) => sources.add(fn);

const GROUPS = [
  [/\/site\/goblin\/[^/]+\/index\.json/, "goblin index"],
  [/\/site\/goblin\//, "goblin tiles"],
  [/\/site\/places\//, "places"],
  [/\/site\/boundaries\//, "boundaries"],
  [/\/site\/transit\//, "transit"],
  [/\/site\/census\//, "census"],
  [/\.gob(\?|$)/, "GOB"],
  [/openfreemap|\.pbf(\?|$)/, "basemap"],
];
const groupOf = (url) => GROUPS.find(([re]) => re.test(url))?.[1] || (/\.(js|css|html|png|svg|woff2?)(\?|$)/.test(url) ? "page" : "other");

const overlap = (a, b, list) => list.reduce((n, t) => n + Math.max(0, Math.min(b, t.end) - Math.max(a, t.start)), 0);

/** The report for t0..t1 (ms since the epoch), as lines of text. */
export async function perfReport(t0, t1, late = () => {}) {
  shown = { t0, t1, late };
  const lists = await Promise.all([requestsSince(t0), ...[...sources].map((fn) => fn(t0).catch(() => []))]);
  const reqs = lists.flat().filter((r) => r.start <= t1).sort((a, b) => a.start - b.start);
  const s = (t) => ((t - t0) / 1000).toFixed(2);
  const lines = ["perf (s from start · requests · kB · first byte, median):"];
  const groups = new Map();
  for (const r of reqs) {
    const g = groupOf(r.url);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  for (const [g, rs] of groups) {
    const ttfbs = rs.map((r) => r.ttfb).filter((x) => x != null).sort((a, b) => a - b);
    const kb = rs.reduce((n, r) => n + r.bytes, 0) / 1000;
    const cached = rs.filter((r) => r.cached).length;
    const start = Math.min(...rs.map((r) => r.start)), end = Math.max(...rs.map((r) => r.end));
    lines.push(`  ${g}: ${s(start)}–${s(end)} · ${rs.length}${cached ? ` (${cached} cached)` : ""} · ${kb.toFixed(0)} kB${ttfbs.length ? ` · ${ttfbs[ttfbs.length >> 1].toFixed(0)} ms` : ""}`);
  }
  // Stretches with nothing in flight.
  const gaps = [];
  let at = t0;
  for (const r of reqs) {
    if (r.start > at) gaps.push([at, r.start]);
    at = Math.max(at, r.end);
  }
  if (t1 > at) gaps.push([at, t1]);
  const idle = gaps.reduce((n, [a, b]) => n + b - a, 0);
  const busy = overlap(t0, t1, longTasks);
  lines.push(`  total ${s(t1)} · nothing in flight ${(idle / 1000).toFixed(2)} · main thread long tasks ${(busy / 1000).toFixed(2)}`);
  const seen = marks.filter((m) => m.t >= t0 && m.t <= t1);
  if (seen.length) lines.push("  " + seen.map((m) => `${m.what} ${s(m.t)}`).join(" · "));
  const big = gaps.filter(([a, b]) => b - a >= 100);
  if (big.length) lines.push("  nothing in flight: " + big.map(([a, b]) => `${s(a)}–${s(b)} (main ${(overlap(a, b, longTasks) / 1000).toFixed(2)})`).join(", "));
  return lines;
}
