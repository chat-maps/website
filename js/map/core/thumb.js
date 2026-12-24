// A map's picture for the maps list: its layers alone, in their colours, over
// a pale shape of its area, drawn straight onto a small canvas. Not the map's
// screen, whose basemap swamps the layers at this size; and drawn at once
// (no image to load), so it can be taken as the map is left.

import { ownColor } from "./labels.js";
import { ownColoured } from "../plugins/index.js";

const BACKGROUND = "#efeeea";
const AREA_FILL = "#ffffff";
const AREA_EDGE = "#b9b8b3";

// Web Mercator, as the map: x and y from 0 to 1.
const mx = (lng) => (lng + 180) / 360;
const my = (lat) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

/**
 * The box [w, s, e, n] widened to the picture's shape (width : height) and
 * padded a little, as a projector from [lng, lat] to pixels.
 */
export function thumbProjector([w, s, e, n], width, height, pad = 0.06) {
  let x0 = mx(w), x1 = mx(e), y0 = my(n), y1 = my(s);
  const want = width / height;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let bw = Math.max(x1 - x0, 1e-9) * (1 + 2 * pad), bh = Math.max(y1 - y0, 1e-9) * (1 + 2 * pad);
  if (bw / bh > want) bh = bw / want;
  else bw = bh * want;
  x0 = cx - bw / 2; y0 = cy - bh / 2;
  const k = width / bw;
  return ([lng, lat]) => [(mx(lng) - x0) * k, (my(lat) - y0) * k];
}

// Each geometry's rings, lines and points, through P.
function* parts(g) {
  if (!g) return;
  const { type, coordinates: c } = g;
  if (type === "Point") yield ["point", c];
  else if (type === "MultiPoint") for (const p of c) yield ["point", p];
  else if (type === "LineString") yield ["line", [c]];
  else if (type === "MultiLineString") yield ["line", c];
  else if (type === "Polygon") yield ["area", c];
  else if (type === "MultiPolygon") for (const p of c) yield ["area", p];
  else if (type === "GeometryCollection") for (const x of g.geometries) yield* parts(x);
}

// Rings or lines in pixels, without the corners less than STEP from the last one kept: they
// can't be seen, and a country's nature reserves have a million.
const STEP = 0.5;
function inPixels(rings, P, close) {
  return rings.map((r) => {
    const out = [];
    let lx, ly;
    for (let i = 0; i < r.length; i++) {
      const [x, y] = P(r[i]);
      if (i && Math.abs(x - lx) < STEP && Math.abs(y - ly) < STEP && (close || i < r.length - 1)) continue;
      out.push([lx = x, ly = y]);
    }
    if (out.length === 1) out.push([lx + STEP, ly]); // (all of it smaller than that: a speck, still there)
    return out;
  });
}

function trace(ctx, rings, close) {
  for (const r of rings) {
    r.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (close) ctx.closePath();
  }
}

// How much thinner a layer's lines and dots are drawn, 1 to THINNEST: as many of London's
// cycleways as there are, at their full width, are a solid blob. The picture's in cells;
// how full the layer would make them, where most of it is, is brought down to FULL.
const CELL = 16, FULL = 0.35, THINNEST = 0.25;
function thinning(marks, width, height, lineWidth, dotSize) {
  const cols = Math.ceil(width / CELL), ink = new Float64Array(cols * Math.ceil(height / CELL));
  const add = (x, y, n) => { if (x >= 0 && y >= 0 && x < width && y < height) ink[Math.floor(y / CELL) * cols + Math.floor(x / CELL)] += n; };
  for (const { kind, at, rings } of marks) {
    if (kind === "point") { add(at[0], at[1], dotSize); continue; }
    for (const r of rings) for (let i = 1; i < r.length; i++) {
      const [ax, ay] = r[i - 1], [bx, by] = r[i], len = Math.hypot(bx - ax, by - ay), n = Math.ceil(len / CELL);
      for (let k = 0; k < n; k++) add(ax + ((bx - ax) * (k + 0.5)) / n, ay + ((by - ay) * (k + 0.5)) / n, (len / n) * lineWidth);
    }
  }
  let all = 0, crowded = 0;
  for (const n of ink) { all += n; crowded += n * n; }
  const full = all ? crowded / all / (CELL * CELL) : 0; // (the cells' fullness, each counted by its ink)
  return Math.max(THINNEST, Math.min(1, FULL / full));
}

/**
 * Draw the picture on `ctx` (a 2D canvas context of `width` × `height`).
 * @param {{ bounds: number[], width: number, height: number, area?: object|object[]|null,
 *   layers: { geojson?: object, style: { color: string, fill?: boolean, visible?: boolean } }[], pins?: { lng: number, lat: number }[] }} o
 */
export function drawThumb(ctx, { bounds, width, height, area = null, layers, pins = [] }) {
  const P = thumbProjector(bounds, width, height);
  const u = width / 160; // (sizes for a 160 px wide picture)
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, width, height);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const areas = (Array.isArray(area) ? area : [area]).filter(Boolean);
  if (areas.length) {
    ctx.beginPath();
    for (const a of areas) for (const [, rings] of parts(a)) trace(ctx, inPixels(rings, P, true), true);
    ctx.fillStyle = AREA_FILL;
    ctx.fill("evenodd");
    ctx.strokeStyle = AREA_EDGE;
    ctx.lineWidth = 0.75 * u;
    ctx.stroke();
  }
  for (const l of layers) {
    if (l.style.visible === false || !l.geojson?.features) continue;
    const own = ownColoured(l.style);
    const marks = [];
    for (const f of l.geojson.features) {
      const p = f.properties || {};
      if (p._hidden || p._outside) continue;
      const color = (own && ownColor(p)) || l.style.color;
      for (const [kind, c] of parts(f.geometry)) marks.push(kind === "point" ? { kind, color, at: P(c) } : { kind, color, rings: inPixels(c, P, kind === "area") });
    }
    const thin = thinning(marks, width, height, 1.3 * u, Math.PI * (1.6 * u) ** 2);
    for (const { kind, color, at, rings } of marks) {
      ctx.beginPath();
      if (kind === "point") {
        // (By its area, as a line by its width: half the ink, half the dot.)
        ctx.arc(at[0], at[1], 1.6 * u * Math.sqrt(thin), 0, 2 * Math.PI);
        ctx.fillStyle = color;
        ctx.fill();
        continue;
      }
      trace(ctx, rings, kind === "area");
      if (kind === "area" && l.style.fill !== false) {
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = color;
        ctx.fill("evenodd");
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = (kind === "area" ? 0.6 : 1.3) * u * thin;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
  }
  for (const pin of pins) {
    if (!Number.isFinite(pin?.lng) || !Number.isFinite(pin?.lat)) continue;
    const [x, y] = P([pin.lng, pin.lat]);
    ctx.beginPath();
    ctx.arc(x, y, 2.6 * u, 0, 2 * Math.PI);
    ctx.fillStyle = "#e11d48";
    ctx.fill();
    ctx.lineWidth = 0.8 * u;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
  }
}
