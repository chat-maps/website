// Export the visible map area as a standalone SVG (Web Mercator, matching the screen).

import { labelPoints, labelColor, ownColor, backdropAreas } from "./labels.js";
import { smallAreaMarkers, markerSize, marksSmallAreas } from "./markers.js";
import { PIN_COLOR, pinsSVG, pinName } from "./pins.js";
import { fieldByKey, classesPresent, ownColoured, pluginCredits, NUMBER_COLORS, NO_DATA } from "../plugins/index.js";
import { arrowsAlong } from "./direction.js";
import { zoomFactor, ARROWS_FROM } from "./zoom.js";
import { dotShown } from "./dots.js";

const R = 6378137;
const merc = ([lon, lat]) => {
  const x = (lon * Math.PI) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
  return [x * R, y * R];
};

function makeProjector([w, s, e, n], width, height) {
  const [x0, y0] = merc([w, n]);
  const [x1, y1] = merc([e, s]);
  const sx = width / (x1 - x0);
  const sy = height / (y0 - y1);
  const P = (pt) => {
    const [x, y] = merc(pt);
    return [Math.round((x - x0) * sx * 10) / 10, Math.round((y0 - y) * sy * 10) / 10];
  };
  P.bounds = [w, s, e, n];
  return P;
}

function ring(coords, P, close) {
  let d = "";
  let prev = null;
  for (const c of coords) {
    const [x, y] = P(c);
    if (prev && prev[0] === x && prev[1] === y) continue;
    d += (d ? "L" : "M") + x + " " + y;
    prev = [x, y];
  }
  return close && d ? d + "Z" : d;
}

function geomPaths(g, P) {
  switch (g.type) {
    case "LineString": return { line: ring(g.coordinates, P) };
    case "MultiLineString": return { line: g.coordinates.map((c) => ring(c, P)).join("") };
    case "Polygon": return { area: g.coordinates.map((c) => ring(c, P, true)).join("") };
    case "MultiPolygon": return { area: g.coordinates.flat().map((c) => ring(c, P, true)).join("") };
    case "Point": return { point: [P(g.coordinates)] };
    case "MultiPoint": return { point: g.coordinates.map(P) };
    case "GeometryCollection": {
      const out = { line: "", area: "", point: [] };
      for (const sub of g.geometries) {
        const r = geomPaths(sub, P);
        out.line += r.line || ""; out.area += r.area || ""; out.point.push(...(r.point || []));
      }
      return out;
    }
    default: return {};
  }
}

const escXml = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);

/** What a layer mostly draws: "point", "line" or "area" (null: nothing loaded).
 * `dots`: how many of its areas are drawn as dots, too small to see (js/core/markers.js). */
export function layerKind(fc, dots = 0) {
  const n = { point: 0, line: 0, area: 0 };
  for (const f of fc?.features || []) {
    if (f.properties?._outside) continue;
    const t = f.geometry?.type || "";
    n[t.includes("Point") ? "point" : t.includes("Line") ? "line" : t.includes("Polygon") ? "area" : "x"]++;
  }
  n.area -= dots;
  n.point += dots;
  const best = Object.entries(n).filter(([k]) => k !== "x").sort((a, b) => b[1] - a[1])[0];
  return best[1] ? best[0] : null;
}

// Areas are filled faintly, so what's under them shows; shaded areas
// (style.shade: a choropleth, coloured by a field) strongly, drawn under the
// layers that aren't shaded so those stay readable.
export const AREA_OPACITY = 0.18;
export const SHADE_OPACITY = 0.6;
export const fillOpacity = (style) => (style?.shade ? SHADE_OPACITY : AREA_OPACITY);

/** Layers in the order they're drawn, bottom first: heatmaps and shaded ones under the rest, each kept in its order. */
const under = (l) => !!(l.style?.shade || l.style?.heat);
export const drawOrder = (layers) => [...layers.filter(under), ...layers.filter((l) => !under(l))];

/** The kind of swatch for a layer's legend rows under it: its own kind (a point layer's classes as dots: a sheet's rows by price). */
export const subRowKind = (kind) => (kind === "area" || kind === "point" ? kind : "line");

/** The colours a layer's swatch shows: its features' own (up to three, commonest
 * first), or for a field whose classes are in order, its first three there;
 * else none (its colour). `fields`: its plugins' (js/plugins/). */
export function swatchColors(style, fc, fields) {
  const field = style.colorBy && fieldByKey(style.colorBy, fields);
  // A number field's ranges, low to high (shaded areas: a choropleth), without "no data".
  if (field?.type === "number" && field.classes) return field.classes.filter((c) => c.value !== NO_DATA.value).map((c) => c.color);
  // Coloured by a field's classes: the first few classes' colours, not the layer's own,
  // which nothing is drawn in.
  if (field?.classes) return classesPresent(fc, field).slice(0, 3).map((c) => c.color);
  return ownColoured(style) ? ownColors(fc) : [];
}

/** A layer's legend rows under it, in the colours it's drawn in: the classes of the
 * field it's coloured by (frequencies, difficulties). [{ label, color, width }] */
export function legendSubRows(style, fc, fields, zoom = null) {
  // A heatmap (js/core/heat.js): one row, its colours from none to its top density.
  if (style.heat) {
    const h = fieldByKey(style.heat, fields);
    return h?.top ? [{ label: `0 – ${HEAT_NUM.format(h.top)}+ ${h.heat?.label || `${h.label} per km²`}`, color: style.color, width: style.width }] : [];
  }
  const field = style.colorBy && fieldByKey(style.colorBy, fields);
  if (!field) return [];
  // A field's note after its classes ("1 dot = 10 households"), a row without a swatch.
  const note = field.legendNote?.(fc, zoom);
  return [...classesPresent(fc, field).map((c) => ({ label: c.label, color: c.color, width: style.width * (c.widen ?? 1) })), ...(note ? [{ label: note, note: true }] : [])];
}

/** A routes layer's own colours: up to three, commonest first. */
export function ownColors(fc) {
  const n = new Map();
  for (const f of fc?.features || []) {
    const c = ownColor(f.properties);
    if (c) n.set(c, (n.get(c) || 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c);
}

/**
 * A legend swatch, 18×18, as SVG markup: a filled square for areas, a stroke
 * for lines (several, in their own colours, for routes), a dot for points.
 */
const HEAT_NUM = new Intl.NumberFormat("en");
export function swatchSVG(kind, style, colors = []) {
  const { width = 2, dash, fill } = style;
  // (Coloured by a field with one class drawn: that class's colour.)
  const color = colors.length === 1 && !style.heat && !style.shade ? colors[0] : style.color;
  // A heatmap, or shaded areas coloured by a figure: its colours side by side, low to high.
  const stripes = (cs) => cs.map((c, i) => `<rect x="${1 + (i * 16) / cs.length}" y="3" width="${16 / cs.length}" height="12" fill="${c}"/>`).join("");
  if (style.heat) return stripes(NUMBER_COLORS);
  if (style.shade && kind === "area" && colors.length > 1) return stripes(colors);
  const da = dash ? ` stroke-dasharray="4 2.5"` : "";
  // Dots: a scatter of them, in the groups' colours.
  if (kind === "point" && style.dots) {
    const cs = colors.length ? colors : [color];
    return [[5, 6], [12, 4.5], [9, 10], [14, 12], [4.5, 13.5], [10, 15]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="2" fill="${cs[i % cs.length]}"/>`).join("");
  }
  // Points coloured by a field: a dot of each of its first classes' colours.
  if (kind === "point" && colors.length > 1) return [[6, 6.5], [12, 6.5], [9, 12]].slice(0, colors.length).map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="3.6" fill="${colors[i]}" stroke="#fff" stroke-width="1"/>`).join("");
  if (kind === "point") return `<circle cx="9" cy="9" r="${Math.min(width + 2.5, 6)}" fill="${color}" stroke="#fff" stroke-width="1.2"/>`;
  if (kind === "line") {
    const cs = colors.length ? colors : [color];
    const sw = Math.min(Math.max(width, 1.5), cs.length > 1 ? 2.5 : 4);
    return cs.map((c, i) => `<path d="M1 ${12 - i * 3.5 + (cs.length - 1) * 1.75}C6 ${4 - i * 3.5 + (cs.length - 1) * 1.75} 11 ${17 - i * 3.5 + (cs.length - 1) * 1.75} 17 ${8 - i * 3.5 + (cs.length - 1) * 1.75}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round"${da}/>`).join("");
  }
  // Labels only (no fill, no border): a letter in the label's colour.
  if (fill === false && style.outline === false) return `<text x="9" y="13.5" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="700" fill="${labelColor(color)}">A</text>`;
  const stroke = style.outline === false ? `stroke="none"` : `stroke="${color}" stroke-width="${Math.min(Math.max(width, 1), 2.5)}"${da}`;
  if (style.shade) return `<rect x="2" y="3" width="14" height="12" rx="2" fill="${color}" fill-opacity="${SHADE_OPACITY}" stroke="${color}" stroke-width="1"/>`;
  // Areas coloured by a field: its first classes' colours side by side.
  if (colors.length > 1) return colors.map((c, i) => `<rect x="${2 + (i * 14) / colors.length}" y="3" width="${14 / colors.length}" height="12" fill="${fill === false ? "none" : c}" fill-opacity="0.35" stroke="${c}" stroke-width="1.5"/>`).join("");
  return `<rect x="2" y="3" width="14" height="12" rx="2" fill="${fill === false ? "none" : color}" fill-opacity="0.25" ${stroke}/>`;
}

// The legend, top left: the title, then a row per visible layer (and one per
// frequency class, under a layer shaded by frequency).
// A text's width in px: measured where there's a canvas (the browser, which
// also draws the exported picture), else estimated from its length.
let measureCtx;
function textWidth(text, size, bold, perChar) {
  if (measureCtx === undefined) {
    try {
      const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : typeof document !== "undefined" ? document.createElement("canvas") : null;
      measureCtx = c?.getContext("2d") || null;
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return text.length * perChar;
  measureCtx.font = `${bold ? "700 " : ""}${size}px sans-serif`;
  return measureCtx.measureText(text).width;
}

function svgLegend(title, layers, subtitle = "", dots = new Map(), pins = [], at = () => [12, 12], zoom = null) {
  const rows = [];
  for (const l of layers.filter((l) => l.style.visible)) {
    const kind = layerKind(l.geojson, dots.get(l.id)) || "area";
    rows.push({ label: l.label, swatch: swatchSVG(kind, l.style, swatchColors(l.style, l.geojson, l.fields)), x: 0 });
    for (const c of legendSubRows(l.style, l.geojson, l.fields, zoom)) rows.push({ label: c.label, swatch: c.note ? "" : swatchSVG(subRowKind(kind), { ...l.style, color: c.color, width: c.width }), x: 14 });
  }
  pins.forEach((p, i) => rows.push({ label: pinName(p, i), x: 0,
    swatch: `<circle cx="9" cy="9" r="8" fill="${PIN_COLOR}"/><text x="9" y="9" text-anchor="middle" dominant-baseline="central" font-size="9" font-weight="700" fill="#fff">${i + 1}</text>` }));
  const ROW = 20;
  const sub = subtitle ? 18 : 0; // the area, under the title
  // Text starts 12 px in (labels 38, past their swatch) and gets 12 px after.
  const w = Math.max(24 + textWidth(title, 16, true, 9.5), 24 + textWidth(subtitle, 12, false, 6.6), ...rows.map((r) => 50 + r.x + textWidth(r.label, 13, false, 7.2)));
  const h = 34 + sub + rows.length * ROW;
  const [lx, ly] = at(w, h).map(Math.round);
  const out = [`<g id="legend" font-family="sans-serif" transform="translate(${lx} ${ly})">`,
    `<rect width="${Math.round(w)}" height="${h}" rx="9" fill="#fff" fill-opacity="0.94" stroke="#ddd"/>`,
    `<text x="12" y="23" font-size="16" font-weight="700" fill="#222">${escXml(title)}</text>`];
  if (subtitle) out.push(`<text x="12" y="${23 + sub}" font-size="12" fill="#6b6b68">${escXml(subtitle)}</text>`);
  rows.forEach((r, i) => {
    const y = 32 + sub + i * ROW;
    out.push(`<g transform="translate(${12 + r.x} ${y})">${r.swatch}</g>`,
      `<text x="${38 + r.x}" y="${y + 13}" font-size="13" fill="#222">${escXml(r.label)}</text>`);
  });
  out.push(`</g>`);
  return Object.assign(out, { w: Math.round(w), h });
}

/** The legend's size with its 12 px margins, for choosing where the picture's edges go. */
export function legendSize({ title, subtitle = "", layers, pins = [] }) {
  const { w, h } = svgLegend(title, layers.filter((l) => l.geojson), subtitle, new Map(), pins);
  return { w: w + 24, h: h + 24 };
}

// A tile's corners [w, s, e, n] in lng/lat.
const tileBox = (x, y, z) => {
  const k = 2 ** z, lng = (v) => (v / k) * 360 - 180, lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / k))) * 180) / Math.PI;
  return [lng(x), lat(y + 1), lng(x + 1), lat(y)];
};
const refOf = (f) => `${f.properties?.["@type"]}/${f.properties?.["@id"]}`;

/** Whether the map draws a feature from the basemap's tiles at this zoom, not from its
 * own shape (js/main.js addTileShapes): a goblin feature's coarse outline from its zoom
 * ("@wz", or 14), and a lake's dot. */
export const fromTiles = (f, zoom) => {
  const p = f.properties || {};
  return !!p["@tile"] && zoom !== null && zoom >= (p["@wz"] ?? 14) && (p._ov === true || (p["@wz"] !== undefined && /Point/.test(f.geometry?.type || "")));
};

// layers: [{ id, label, style, geojson }]; area: (Multi)Polygons, or null
// for the map view. Outside the area, a scrim dims the layers, as on screen.
// tiles: by layer id, the shapes the map draws from the basemap's tiles at `zoom`
// (js/core/ofmways.js tileShapes): { z, tiles: [{ x, y, fills, outlines, lines }],
// failed: the features whose tiles couldn't be read (drawn from their own shapes) },
// each tile's drawn clipped to it, as the map does, so their cuts at its buffer's edge
// don't show; those features' own shapes aren't drawn (fromTiles).
export function buildSVG({ title, subtitle = "", bounds, width, height, background = "#f7f5f0", layers: all, pins = [], area = null, scrimOpacity = 0.6, outsideColor = "#6b7280", legend = true, legendCorner = "tl", credit = "© OpenStreetMap contributors", terrain = false, zoom = null, only = null, tiles = null }) {
  // Sizes for the map's zoom, as on screen (js/core/zoom.js); none given: as the layers say.
  const scale = zoom === null ? 1 : zoomFactor(zoom);
  const P = makeProjector(bounds, width, height);
  // Parts of lines outside the area (_outside, see js/core/area.js) are drawn thin and grey.
  const part = (l, outside) => l.geojson && { ...l.geojson, features: l.geojson.features.filter((f) => !!f.properties?._outside === outside) };
  const layers = all.map((l) => ({ ...l, geojson: part(l, false), outside: part(l, true) }));
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<title>${escXml(title)}</title>`,
    `<defs><clipPath id="view"><rect width="${width}" height="${height}"/></clipPath></defs>`,
    `<rect width="${width}" height="${height}" fill="${background}"/>`,
    `<g clip-path="url(#view)" fill="none" stroke-linejoin="round" stroke-linecap="round">`,
  ];
  const dots = new Map(); // layer id -> how many of its areas are dots
  for (const l of drawOrder(layers)) {
    if (!l.style.visible || !l.geojson) continue;
    // A heatmap is drawn by the map (js/core/heat.js); the PNG takes it from the map's canvas.
    if (l.style.heat) continue;
    const { color, dash, fill } = l.style;
    const w = Math.round(l.style.width * scale * 100) / 100;
    let area = "", line = "", pts = [];
    // (Not what plugins hide: a run's route where its pieces draw it, js/plugins/pistes/runs.js. Its name still labels.)
    // (Dots: those shown at the map's zoom, js/core/dots.js.)
    const vt = tiles?.[l.id];
    const byTiles = (f) => !!vt && fromTiles(f, zoom) && !vt.failed?.has(refOf(f));
    const drawn = l.geojson.features.filter((f) => !f.properties?._hidden && (!l.style.dots || dotShown(f.properties, zoom)) && !byTiles(f));
    const own = ownColoured(l.style); // features in their own colours: a field's class (_c), or OSM's
    for (const f of drawn) {
      const r = geomPaths(f.geometry, P);
      const c = own ? ownColor(f.properties) : "";
      area += r.area || ""; line += r.line || ""; pts.push(...(r.point || []).map((p) => [...p, c]));
    }
    // Areas too small to see, as dots like the points (js/core/markers.js).
    // (Not for areas with neither fill nor border: just their labels. As on the map, a lake drawn from the tiles too.)
    const marks = marksSmallAreas(l.style) ? smallAreaMarkers(l.geojson, P, markerSize(l.style.width)).features : [];
    dots.set(l.id, marks.length);
    for (const m of marks) pts.push([...P(m.geometry.coordinates), own ? m.properties._colour || "" : ""]);
    const da = dash ? ` stroke-dasharray="${w * 3} ${w * 2}"` : "";
    parts.push(`<g id="${escXml(l.id)}" data-label="${escXml(l.label)}">`);
    const beyond = l.outside.features.filter((f) => !f.properties?._hidden).map((f) => geomPaths(f.geometry, P).line || "").join("");
    if (beyond) parts.push(`<path d="${beyond}" stroke="${outsideColor}" stroke-width="${Math.max(1, w * 0.6)}"/>`);
    // Areas behind lines (ski runs' areas, js/core/labels.js): filled only, if at all.
    const backdrop = backdropAreas(l.geojson);
    const noBorder = backdrop || l.style.outline === false;
    // Shaded areas: thin white borders between them.
    const outline = (c) => (noBorder ? `stroke="none"` : l.style.shade ? `stroke="#fff" stroke-width="${Math.max(0.5, w * 0.4)}"` : `stroke="${c}" stroke-width="${w}"${da}`);
    const op = fillOpacity(l.style);
    if (noBorder && !fill) {
      // (not drawn)
    } else if (area && own) {
      // Ski runs' areas in their difficulty's colour: one path per feature.
      for (const f of drawn) {
        const d = geomPaths(f.geometry, P).area;
        const c = ownColor(f.properties) || color;
        if (d) parts.push(`<path d="${d}" fill="${fill ? c : "none"}" fill-opacity="${op}" fill-rule="evenodd" ${outline(c)}/>`);
      }
    } else if (area) parts.push(`<path d="${area}" fill="${fill ? color : "none"}" fill-opacity="${op}" fill-rule="evenodd" ${outline(color)}/>`);
    // Shapes from the basemap's tiles, each tile's clipped to it.
    for (const t of vt?.tiles || []) {
      const fd = fill ? t.fills.map((r) => ring(r, P, true)).join("") : "";
      const od = noBorder ? "" : t.outlines.map((r) => ring(r, P)).join("");
      const ld = t.lines.map((r) => ring(r, P)).join("");
      if (!fd && !od && !ld) continue;
      const [tw, ts, te, tn] = tileBox(t.x, t.y, vt.z);
      const [x0, y0] = P([tw, tn]), [x1, y1] = P([te, ts]);
      const id = `vt-${escXml(l.id)}-${vt.z}-${t.x}-${t.y}`;
      parts.push(`<clipPath id="${id}"><rect x="${x0}" y="${y0}" width="${Math.round((x1 - x0) * 10) / 10}" height="${Math.round((y1 - y0) * 10) / 10}"/></clipPath>`, `<g clip-path="url(#${id})">`);
      if (fd) parts.push(`<path d="${fd}" fill="${color}" fill-opacity="${op}" stroke="none"/>`);
      if (od) parts.push(`<path d="${od}" ${outline(color)}/>`);
      if (ld) parts.push(`<path d="${ld}" stroke="${color}" stroke-width="${w}"${da}/>`);
      parts.push(`</g>`);
    }
    if (line && own) {
      // Each feature in its own colour, wider and on top as its class says
      // (js/plugins/ applyStyleFields): one path per feature.
      const fs = [...drawn].sort((a, b) => (a.properties._rank ?? 0) - (b.properties._rank ?? 0));
      for (const f of fs) {
        const d = geomPaths(f.geometry, P).line;
        const c = ownColor(f.properties) || color;
        const sw = Math.round(w * (f.properties._widen ?? 1) * 10) / 10;
        if (d) parts.push(`<path d="${d}" stroke="${c}" stroke-width="${sw}"${da}/>`);
      }
    } else if (line) parts.push(`<path d="${line}" stroke="${color}" stroke-width="${w}"${da}/>`);
    // Which way each line goes (js/core/direction.js), as on the map: a chevron every 70px.
    if (l.style.arrows && (zoom === null || zoom >= ARROWS_FROM)) {
      const k = Math.max(0.6, w / 3);
      const chevron = [[-5.5, -7], [5.5, 0], [-5.5, 7], [-2, 0]].map(([x, y]) => `${Math.round(x * k * 10) / 10},${Math.round(y * k * 10) / 10}`).join(" ");
      for (const f of drawn) {
        const g = f.geometry;
        const dir = f.properties?._dir;
        if (!dir || !g || !/LineString/.test(g.type)) continue;
        const c = (own && ownColor(f.properties)) || color;
        for (const line of g.type === "LineString" ? [g.coordinates] : g.coordinates) {
          for (const a of arrowsAlong(line.map(P), 70, dir)) {
            parts.push(`<polygon points="${chevron}" transform="translate(${Math.round(a.x * 10) / 10} ${Math.round(a.y * 10) / 10}) rotate(${Math.round(a.angle)})" fill="${c}" stroke="#fff" stroke-width="1" stroke-linejoin="round"/>`);
          }
        }
      }
    }
    for (const [x, y, c] of pts) parts.push(l.style.dots ? `<circle cx="${x}" cy="${y}" r="1.6" fill="${c || color}" fill-opacity="0.85"/>` : `<circle cx="${x}" cy="${y}" r="${w + 1.5}" fill="${c || color}" stroke="#fff" stroke-width="1"/>`);
    parts.push(`</g>`);
  }
  if (area) {
    const outlines = area.map((g) => geomPaths(g, P).area || "").join("");
    parts.push(`<path id="scrim" d="M0 0H${width}V${height}H0Z${outlines}" fill="${background}" fill-opacity="${scrimOpacity}" fill-rule="evenodd" stroke="none"/>`);
    parts.push(`<path id="area" d="${outlines}" stroke="#333" stroke-opacity="0.6" stroke-width="1.5" stroke-dasharray="4 2"/>`);
  }
  parts.push(`</g>`);
  const featuresEnd = parts.length; // the features end, the labels, pins and legend begin
  parts.push(...svgLabels(layers, P, width, height));
  parts.push(...pinsSVG(pins, P));
  // Credits, bottom right: OSM, then the timetables behind the routes shown,
  // wrapped to fit (about 5.5 px a character at this size).
  const credits = creditLines(credit, all, width, { terrain });
  // The legend in a corner (tl, tr, bl, br), 12 px in; at bottom right, above the credits.
  if (legend) parts.push(...svgLegend(title, all.filter((l) => l.geojson), subtitle, dots, pins, (w, h) => [legendCorner[1] === "r" ? width - w - 12 : 12, legendCorner[0] === "b" ? height - h - 12 - (legendCorner[1] === "r" ? creditsHeight(credits) : 0) : 12], zoom));
  credits.reverse().forEach((c, i) => parts.push(`<text x="${width - 6}" y="${height - 6 - i * 12}" text-anchor="end" font-family="sans-serif" font-size="10" fill="#555" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${escXml(c)}</text>`));
  parts.push(`</svg>`);
  // Either half alone, to draw something between them (the PNG export puts
  // the basemap's labels there): "features", or the "overlay" over them.
  if (only === "features") return [...parts.slice(0, featuresEnd), `</svg>`].join("\n");
  if (only === "overlay") return [...parts.slice(0, 3), ...parts.slice(featuresEnd)].join("\n");
  return parts.join("\n");
}

/** The height the credits take at the bottom right, for keeping clear of them. */
export const creditsHeight = (lines) => lines.length * 12 + 4;

/** The credit lines: `credit`, then the sources of plugins' facts shown (the
 * timetables behind the routes), wrapped to `width`. */
export function creditLines(credit, layers, width, { terrain = false } = {}) {
  const credits = [credit];
  if (terrain) credits.push("Terrain: © Mapterhorn"); // the hillshading
  const max = Math.max(30, Math.floor((width - 12) / 5.5));
  for (const { group, names } of pluginCredits(layers)) {
    let line = `${group}: `;
    for (const [i, { name }] of names.entries()) {
      const piece = name + (i < names.length - 1 ? ", " : "");
      if (line.length + piece.length > max && line.trim() !== `${group}:`) (credits.push(line.trimEnd()), (line = ""));
      line += piece;
    }
    credits.push(line);
  }
  return credits;
}

// Labels, horizontal, beside points and centred on areas and lines. Like the
// map, a label that would overlap one already placed is left out, and the
// layer with fewer labels goes first. Text width is estimated, as there is
// no font to measure.
const FONT_SIZE = 13; // unless the layer says (style.labelSize)
function svgLabels(layers, P, width, height) {
  const placed = [];
  const out = [];
  const view = P.bounds;
  const labelled = layers
    .filter((l) => l.style.visible && l.style.labels && l.geojson)
    .map((l) => ({ l, points: labelPoints(l.geojson, { view }) }))
    .sort((a, b) => a.points.length - b.points.length);
  // A stand-in name (a playground's park: js/plugins/within) isn't said again where that park is labelled itself.
  const own = new Set(labelled.flatMap(({ points }) => points.filter((lp) => !lp.standIn && lp.ref).map((lp) => lp.ref)));
  for (const x of labelled) x.points = x.points.filter((lp) => !lp.standIn || !own.has(lp.standInRef));
  for (const { l, points } of labelled) {
    const size = l.style.labelSize || FONT_SIZE;
    const texts = [];
    for (const lp of points) {
      const [x, y] = P(lp.coordinates);
      const w = lp.name.length * size * 0.55;
      const h = size * 1.2;
      const dx = lp.kind === "point" ? l.style.width + 5 : -w / 2;
      const box = [x + dx - 2, y - h / 2 - 2, x + dx + w + 2, y + h / 2 + 2];
      if (box[2] < 0 || box[0] > width || box[3] < 0 || box[1] > height) continue;
      if (placed.some((b) => b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3])) continue;
      placed.push(box);
      const anchor = lp.kind === "point" ? "start" : "middle";
      const own = (ownColoured(l.style) && lp.color ? ` fill="${labelColor(lp.color)}"` : "") + (lp.standIn ? ' font-style="italic"' : "");
      texts.push(`<text${own} x="${Math.round((lp.kind === "point" ? x + dx : x) * 10) / 10}" y="${y}" text-anchor="${anchor}" dominant-baseline="central">${escXml(lp.name)}</text>`);
    }
    if (texts.length) {
      out.push(`<g id="${escXml(l.id)}-labels" font-family="sans-serif" font-size="${size}" fill="${labelColor(l.style.color)}" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">`, ...texts, `</g>`);
    }
  }
  return out;
}
