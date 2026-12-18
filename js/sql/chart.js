// The SQL page's chart (sql.js): a result whose first column is numbers, in order (its x),
// and whose next one to four are numbers too (its lines), drawn as a line chart above
// its table (a share of homes by metres to a bus stop: a cumulative distribution, say).
// Lines take the validated categorical slots in order; one axis; a crosshair and tooltip.
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600"];
const INK = "#191919", INK2 = "#666666", GRID = "#e5e7eb";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Which columns chart: { x, ys } (indexes), or null if the rows aren't that shape. */
export function chartable(columns, rows) {
  if (rows.length < 3 || columns.length < 2) return null;
  for (let i = 0; i < rows.length; i++) if (!isNum(rows[i][0]) || (i && rows[i][0] <= rows[i - 1][0])) return null;
  const ys = columns.map((c, k) => k).slice(1).filter((k) => rows.every((r) => r[k] == null || isNum(r[k])) && rows.some((r) => isNum(r[k])));
  return ys.length && ys.length <= SERIES.length && ys.length === columns.length - 1 ? { x: 0, ys } : null;
}

// Round steps for an axis from lo to hi: about n ticks.
function ticks(lo, hi, n = 5) {
  const span = hi - lo || Math.abs(hi) || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.floor(lo / step + 1e-9) * step; v < hi + step - step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}
const fmt = (v) => (Math.abs(v) >= 1e4 ? v.toLocaleString("en") : String(+v.toPrecision(6)));

/** An SVG line chart of rows (chartable's columns), in an element, width fitting it. */
export function lineChart(columns, rows, { x, ys }, width = 520, height = 240) {
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const wrap = document.createElement("div");
  wrap.className = "chart";
  const m = { l: 52, r: 24, t: 10, b: 36 };
  const xs = rows.map((r) => r[x]), all = ys.flatMap((k) => rows.map((r) => r[k]).filter(isNum));
  const x0 = xs[0], x1 = xs[xs.length - 1];
  let y0 = Math.min(0, ...all), y1 = Math.max(...all);
  const yt = ticks(y0, y1);
  y0 = Math.min(y0, yt[0]); y1 = Math.max(y1, yt[yt.length - 1]);
  const W = width - m.l - m.r, H = height - m.t - m.b;
  const sx = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * W, sy = (v) => m.t + H - ((v - y0) / (y1 - y0 || 1)) * H;
  const svg = mk("svg", { viewBox: `0 0 ${width} ${height}`, width: "100%", role: "img", "aria-label": `${ys.map((k) => columns[k]).join(", ")} by ${columns[x]}` });
  // Grid and axes: recessive.
  for (const v of yt) {
    svg.append(mk("line", { x1: m.l, x2: m.l + W, y1: sy(v), y2: sy(v), stroke: GRID, "stroke-width": 1 }));
    svg.append(mk("text", { x: m.l - 6, y: sy(v) + 4, "text-anchor": "end", "font-size": 11, fill: INK2 }, fmt(v)));
  }
  for (const v of ticks(x0, x1, 6).filter((v) => v >= x0 && v <= x1)) svg.append(mk("text", { x: sx(v), y: m.t + H + 16, "text-anchor": "middle", "font-size": 11, fill: INK2 }, fmt(v)));
  svg.append(mk("line", { x1: m.l, x2: m.l + W, y1: m.t + H, y2: m.t + H, stroke: INK2, "stroke-width": 1 }));
  svg.append(mk("text", { x: m.l + W / 2, y: height - 4, "text-anchor": "middle", "font-size": 12, fill: INK }, columns[x]));
  // The lines: 2 px, a gap where a value is NULL.
  ys.forEach((k, s) => {
    let d = "", pen = false;
    rows.forEach((r) => { if (!isNum(r[k])) { pen = false; return; } d += `${pen ? "L" : "M"}${sx(r[x]).toFixed(1)},${sy(r[k]).toFixed(1)}`; pen = true; });
    svg.append(mk("path", { d, fill: "none", stroke: SERIES[s], "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  });
  // Hover: a crosshair at the nearest x, its dots, and a tooltip.
  const hair = mk("line", { y1: m.t, y2: m.t + H, stroke: INK2, "stroke-width": 1, "stroke-dasharray": "3 3", visibility: "hidden" });
  const dots = ys.map((k, s) => mk("circle", { r: 4, fill: SERIES[s], stroke: "#fff", "stroke-width": 2, visibility: "hidden" }));
  svg.append(hair, ...dots);
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  const hit = mk("rect", { x: m.l, y: m.t, width: W, height: H, fill: "transparent" });
  svg.append(hit);
  const at = (e) => {
    const box = svg.getBoundingClientRect(), px = ((e.clientX - box.left) / box.width) * width;
    let lo = 0, hi = rows.length - 1;
    const v = x0 + ((px - m.l) / W) * (x1 - x0);
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < v) lo = mid; else hi = mid; }
    return Math.abs(xs[lo] - v) <= Math.abs(xs[hi] - v) ? lo : hi;
  };
  hit.addEventListener("pointermove", (e) => {
    const i = at(e), r = rows[i], cx = sx(r[x]);
    hair.setAttribute("x1", cx); hair.setAttribute("x2", cx); hair.setAttribute("visibility", "visible");
    ys.forEach((k, s) => { const ok = isNum(r[k]); dots[s].setAttribute("visibility", ok ? "visible" : "hidden"); if (ok) { dots[s].setAttribute("cx", cx); dots[s].setAttribute("cy", sy(r[k])); } });
    tip.replaceChildren();
    const head = document.createElement("div");
    head.textContent = `${columns[x]} ${fmt(r[x])}`;
    tip.append(head, ...ys.map((k, s) => {
      const line = document.createElement("div"), key = document.createElement("span");
      key.className = "key"; key.style.background = SERIES[s];
      line.append(key, `${columns[k]} ${isNum(r[k]) ? fmt(r[k]) : "—"}`);
      return line;
    }));
    tip.hidden = false;
    const box = svg.getBoundingClientRect(), left = (cx / width) * box.width;
    tip.style.left = `${left > box.width / 2 ? left - tip.offsetWidth - 10 : left + 10}px`;
    tip.style.top = `${m.t}px`;
  });
  hit.addEventListener("pointerleave", () => { hair.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden")); tip.hidden = true; });
  // A legend for two or more lines (one names itself in the tooltip and the table).
  if (ys.length > 1) {
    const legend = document.createElement("div");
    legend.className = "chart-legend";
    legend.append(...ys.map((k, s) => { const item = document.createElement("span"), key = document.createElement("span"); key.className = "key"; key.style.background = SERIES[s]; item.append(key, columns[k]); return item; }));
    wrap.append(legend);
  } else {
    const title = document.createElement("div");
    title.className = "chart-legend";
    title.textContent = columns[ys[0]];
    wrap.append(title);
  }
  wrap.append(svg, tip);
  return wrap;
}
