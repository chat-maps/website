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

// (Corners less than this many pixels from the last one drawn are left out: they can't be
// seen, and a country's nature reserves have a million.)
const STEP = 0.5;
function trace(ctx, rings, P, close) {
  for (const r of rings) {
    let lx = 0, ly = 0, n = 0;
    for (let i = 0; i < r.length; i++) {
      const [x, y] = P(r[i]);
      if (!i) ctx.moveTo(x, y);
      else if (Math.abs(x - lx) >= STEP || Math.abs(y - ly) >= STEP || (!close && i === r.length - 1)) ctx.lineTo(x, y);
      else continue;
      lx = x; ly = y; n++;
    }
    if (n === 1) ctx.lineTo(lx + STEP, ly); // (all of it smaller than that: a speck, still there)
    if (close) ctx.closePath();
  }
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
    for (const a of areas) for (const [, rings] of parts(a)) trace(ctx, rings, P, true);
    ctx.fillStyle = AREA_FILL;
    ctx.fill("evenodd");
    ctx.strokeStyle = AREA_EDGE;
    ctx.lineWidth = 0.75 * u;
    ctx.stroke();
  }
  for (const l of layers) {
    if (l.style.visible === false || !l.geojson?.features) continue;
    const own = ownColoured(l.style);
    for (const f of l.geojson.features) {
      const p = f.properties || {};
      if (p._hidden || p._outside) continue;
      const color = (own && ownColor(p)) || l.style.color;
      for (const [kind, c] of parts(f.geometry)) {
        ctx.beginPath();
        if (kind === "point") {
          const [x, y] = P(c);
          ctx.arc(x, y, 1.6 * u, 0, 2 * Math.PI);
          ctx.fillStyle = color;
          ctx.fill();
          continue;
        }
        trace(ctx, c, P, kind === "area");
        if (kind === "area") {
          if (l.style.fill !== false) {
            ctx.globalAlpha = 0.45;
            ctx.fillStyle = color;
            ctx.fill("evenodd");
            ctx.globalAlpha = 1;
          }
          ctx.lineWidth = 0.6 * u;
        } else ctx.lineWidth = 1.3 * u;
        ctx.strokeStyle = color;
        ctx.stroke();
      }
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
