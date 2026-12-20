// The SQL page's charts (sql.js), above a result's table. A line chart: a first column of
// numbers, in order (its x), and one to four more of numbers (its lines): a share of
// homes by metres to a bus stop, say. A bar chart: a first column of text (its bars'
// names) and one to four of numbers (#630): Kitchener's cafés by cuisine. Bars take a
// row's `color` and `label` (layers.js's columns) where there's one number column. A
// `chart` column says which: 'none', neither; 'bar', bars even by a column of numbers (a
// histogram's bands); else as the columns are. Lines take the validated categorical slots
// in order; one axis; a crosshair and tooltip (a bar: its own tooltip).
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600"];
const INK = "#191919", INK2 = "#666666", GRID = "#e5e7eb";
// (Bars drawn at most; past them, sql.js says so.)
export const BARS_MAX = 25;
// (Columns a chart reads, not draws.)
const STYLE = ["chart", "color", "label"];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Which columns chart as lines: { x, ys } (indexes), or null if the rows aren't that shape. */
export function chartable(columns, rows) {
  if (rows.length < 3 || columns.length < 2) return null;
  for (let i = 0; i < rows.length; i++) if (!isNum(rows[i][0]) || (i && rows[i][0] <= rows[i - 1][0])) return null;
  const ys = columns.map((c, k) => k).slice(1).filter((k) => rows.every((r) => r[k] == null || isNum(r[k])) && rows.some((r) => isNum(r[k])));
  return ys.length && ys.length <= SERIES.length && ys.length === columns.length - 1 ? { x: 0, ys } : null;
}

/** A result's chart: { kind: "line" | "bar", x, ys, color, label } (indexes; color and
 *  label, a bar chart's, -1 none), or null. Its columns but `chart`, `color` and `label`
 *  are its shape (bars: not with lon and lat, the map's); `chart`'s first value: 'none', no chart; 'bar', bars. */
export function chartOf(columns, rows) {
  const at = (c) => columns.indexOf(c);
  const ask = at("chart") >= 0 ? String(rows[0]?.[at("chart")] ?? "").toLowerCase() : "";
  if (ask === "none" || !rows.length) return null;
  const keep = columns.map((c, k) => k).filter((k) => !STYLE.includes(columns[k]));
  if (keep.length < 2 || keep.length > SERIES.length + 1) return null;
  const line = ask !== "bar" && chartable(keep.map((k) => columns[k]), rows.map((r) => keep.map((j) => r[j])));
  if (line) return { kind: "line", x: keep[0], ys: line.ys.map((j) => keep[j]), color: -1, label: -1 };
  // (Not a point's lon and lat: the map draws those.)
  if (at("lon") >= 0 && at("lat") >= 0) return null;
  const [x, ...ys] = keep;
  const named = ask === "bar" ? rows.every((r) => r[x] != null) : rows.every((r) => r[x] == null || typeof r[x] === "string") && rows.some((r) => typeof r[x] === "string");
  if (!named || rows.length < 2) return null;
  if (!ys.every((k) => rows.every((r) => r[k] == null || isNum(r[k])) && rows.some((r) => isNum(r[k])))) return null;
  return { kind: "bar", x, ys, color: ys.length === 1 ? at("color") : -1, label: ys.length === 1 ? at("label") : -1 };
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

/** An SVG bar chart (chartOf's, kind "bar"): a bar a row, the first BARS_MAX, across, from
 *  0; its name down the side and its number at its end; several number columns, bars side
 *  by side in each row, and a legend. Each bar's tooltip, on hover. */
export function barChart(columns, rows, { x, ys, color = -1, label = -1 }, width = 520) {
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const wrap = document.createElement("div");
  wrap.className = "chart";
  const shown = rows.slice(0, BARS_MAX);
  const name = (r) => (r[x] == null ? "(none)" : String(r[x]));
  // (Names: as wide as the longest, at most 40% of it; longer, cut, whole in the tooltip.
  // Measured as the page draws them: 12 px of its font.)
  const ctx = document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = `12px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
  const wide = (t) => (ctx ? ctx.measureText(t).width : t.length * 7.2);
  const nameW = Math.min(width * 0.4, Math.max(40, ...shown.map((r) => wide(name(r)))));
  const fit = (t) => { if (wide(t) <= nameW) return t; while (t.length > 1 && wide(t + "…") > nameW) t = t.slice(0, -1); return t + "…"; };
  const thick = ys.length === 1 ? 16 : Math.max(6, Math.floor(20 / ys.length)), gap = 2;
  const band = ys.length * thick + (ys.length - 1) * gap + 8;
  const m = { l: nameW + 10, r: 48, t: 20, b: 6 };
  const W = width - m.l - m.r, H = shown.length * band, height = m.t + H + m.b;
  const all = ys.flatMap((k) => shown.map((r) => r[k]).filter(isNum));
  let v0 = Math.min(0, ...all), v1 = Math.max(0, ...all);
  const vt = ticks(v0, v1, 4);
  v0 = Math.min(v0, vt[0]); v1 = Math.max(v1, vt[vt.length - 1]);
  const sx = (v) => m.l + ((v - v0) / (v1 - v0 || 1)) * W;
  const svg = mk("svg", { viewBox: `0 0 ${width} ${height}`, width: "100%", role: "img", "aria-label": `${ys.map((k) => columns[k]).join(", ")} by ${columns[x]}` });
  // Grid and axis: recessive, the values along the top.
  for (const v of vt) {
    svg.append(mk("line", { x1: sx(v), x2: sx(v), y1: m.t, y2: m.t + H, stroke: GRID, "stroke-width": 1 }));
    svg.append(mk("text", { x: sx(v), y: m.t - 6, "text-anchor": "middle", "font-size": 11, fill: INK2 }, fmt(v)));
  }
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  const fill = (r, s) => (color >= 0 && r[color] != null && CSS.supports("color", String(r[color])) ? String(r[color]) : SERIES[s]);
  // A bar: rounded at its end (4 px), square at the baseline.
  const bar = (a, b, y, h, c) => {
    const left = Math.min(a, b), w = Math.abs(b - a), rr = Math.min(4, w, h / 2);
    if (w <= 0) return null;
    const d = b >= a
      ? `M${left},${y}h${w - rr}a${rr},${rr} 0 0 1 ${rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 1 ${-rr},${rr}h${-(w - rr)}z`
      : `M${left + w},${y}h${-(w - rr)}a${rr},${rr} 0 0 0 ${-rr},${rr}v${h - 2 * rr}a${rr},${rr} 0 0 0 ${rr},${rr}h${w - rr}z`;
    return mk("path", { d, fill: c });
  };
  shown.forEach((r, i) => {
    const top = m.t + i * band + 4;
    svg.append(mk("text", { x: m.l - 8, y: top + (band - 8) / 2 + 4, "text-anchor": "end", "font-size": 12, fill: INK }, fit(name(r))));
    ys.forEach((k, s) => {
      if (!isNum(r[k])) return;
      const y = top + s * (thick + gap), b = bar(sx(0), sx(r[k]), y, thick, fill(r, s));
      if (b) svg.append(b);
      // Its number at its end (one number column: its label, if it has one); more than
      // two columns, none (too close to read: the tooltip's).
      if (ys.length > 2) return;
      const text = label >= 0 ? (r[label] == null ? "" : String(r[label])) : fmt(r[k]);
      const neg = r[k] < 0;
      svg.append(mk("text", { x: sx(r[k]) + (neg ? -4 : 4), y: y + thick / 2 + 4, "text-anchor": neg ? "end" : "start", "font-size": 11, fill: INK2 }, text));
    });
    // (Hover: the whole row, its tooltip.)
    const hit = mk("rect", { x: 0, y: top - 4, width, height: band, fill: "transparent" });
    hit.addEventListener("pointermove", (e) => {
      tip.replaceChildren();
      const head = document.createElement("div");
      head.textContent = name(r);
      tip.append(head, ...ys.map((k, s) => {
        const line = document.createElement("div"), key = document.createElement("span");
        key.className = "key"; key.style.background = fill(r, s);
        line.append(key, `${columns[k]} ${isNum(r[k]) ? fmt(r[k]) : "—"}`);
        return line;
      }));
      tip.hidden = false;
      // (By the pointer, on whichever side has room.)
      const box = wrap.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
      tip.style.left = `${px > box.width / 2 ? px - tip.offsetWidth - 12 : px + 12}px`;
      tip.style.top = `${py + 12}px`;
    });
    hit.addEventListener("pointerleave", () => { tip.hidden = true; });
    svg.append(hit);
  });
  svg.append(mk("line", { x1: sx(0), x2: sx(0), y1: m.t, y2: m.t + H, stroke: INK2, "stroke-width": 1 }));
  const legend = document.createElement("div");
  legend.className = "chart-legend";
  if (ys.length > 1) legend.append(...ys.map((k, s) => { const item = document.createElement("span"), key = document.createElement("span"); key.className = "key"; key.style.background = SERIES[s]; item.append(key, columns[k]); return item; }));
  else legend.textContent = columns[ys[0]];
  wrap.append(legend, svg, tip);
  return wrap;
}
