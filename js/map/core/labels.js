// Feature labels: the OSM name of each feature. Pure functions, no DOM.
// Points are labelled where they are; polygons at the point farthest from their edges
// (not once per map tile, as MapLibre would); lines along themselves on the
// map, and at their middle in an SVG.

import { ringBox } from "../../shared/area.js";

// Routes go by their number ("7", "201"): short enough to fit along the line.
/** A stand-in for a thing's name, where it has none (a playground: the park it's in; js/map/plugins/within), or "". */
export const standInText = (props) => (props && !labelText(props) && typeof props._standin === "string" ? props._standin.trim() : "");

export const labelText = (props) => {
  if (!props) return "";
  if (props.type === "route" && typeof props.ref === "string" && props.ref.trim()) return props.ref.trim();
  const name = typeof props.name === "string" ? props.name : props._name; // (or a plugin's name for it: a run's piste:name)
  return typeof name === "string" ? name.trim() : "";
};

/**
 * Joins line parts that meet end to end into longer lines. Route relations
 * come as one part per street segment, too short for a label to fit along.
 */
/**
 * In a layer of lines that also has areas (ski runs, with the runs' areas),
 * the areas are a backdrop for the lines: filled, without an outline (which
 * looks like a run, zoomed out), a dot, a label, or a hover of their own.
 * Only where the lines are as many as the areas, at least: a few parks mapped
 * as open ways don't make Ontario's 800 parks a backdrop (issue #355).
 */
export function backdropAreas(fc) {
  let lines = 0, areas = 0;
  for (const f of fc?.features || []) {
    const t = f.geometry?.type;
    if (t === "LineString" || t === "MultiLineString") lines++;
    else if (t === "Polygon" || t === "MultiPolygon") areas++;
  }
  return lines > 0 && areas > 0 && lines >= areas;
}

/** A feature's own colour, as #rrggbb, or "": its class's in the field its layer is
 * coloured by (a ski run's difficulty), else its OSM colour (routes have one). */
export function ownColor(props) {
  // A plugin field's class colour, where the layer is coloured by one
  // (js/map/plugins/ applyStyleFields), else OSM's colour tag, else a marker's copy.
  const c = typeof props?._c === "string" ? props._c : typeof props?.colour === "string" ? props.colour.trim().toLowerCase() : typeof props?._colour === "string" ? props._colour : "";
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{3}$/.test(c)) return "#" + [...c.slice(1)].map((x) => x + x).join("");
  return "";
}

export function mergeLines(parts) {
  const key = (p) => `${p[0]},${p[1]}`;
  const ends = new Map(); // endpoint -> indexes of parts ending there
  parts.forEach((l, i) => {
    for (const p of [l[0], l.at(-1)]) ends.set(key(p), [...(ends.get(key(p)) || []), i]);
  });
  const used = new Set();
  const next = (pt) => (ends.get(key(pt)) || []).find((j) => !used.has(j));
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (used.has(i) || parts[i].length < 2) continue;
    used.add(i);
    let line = [...parts[i]];
    for (const atEnd of [true, false]) {
      for (let j = next(atEnd ? line.at(-1) : line[0]); j !== undefined; j = next(atEnd ? line.at(-1) : line[0])) {
        used.add(j);
        let q = parts[j];
        const join = atEnd ? line.at(-1) : line[0];
        if (atEnd) line = line.concat(key(q[0]) === key(join) ? q.slice(1) : [...q].reverse().slice(1));
        else line = (key(q.at(-1)) === key(join) ? q.slice(0, -1) : [...q].reverse().slice(0, -1)).concat(line);
      }
    }
    out.push(line);
  }
  return out;
}

// Squared distance from p to segment ab, with x scaled by k (shrinks degrees
// of longitude away from the equator).
function segDist2([px, py], [ax, ay], [bx, by], k) {
  let dx = (bx - ax) * k, dy = by - ay;
  let t = dx || dy ? (((px - ax) * k) * dx + (py - ay) * dy) / (dx * dx + dy * dy) : 0;
  t = Math.max(0, Math.min(1, t));
  dx = (px - ax) * k - t * dx;
  dy = py - ay - t * dy;
  return dx * dx + dy * dy;
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return Math.abs(a / 2);
}

/**
 * The point inside a polygon (rings: outer then holes) farthest from any
 * edge, its "pole of inaccessibility": where a label has the most room.
 * Polylabel's method (Mapbox, 2016): split the box into square cells, then
 * keep splitting the cells that could still hold a better point, best first,
 * until none can by more than `precision` (a fraction of the polygon's size).
 * Longitude is scaled by latitude, so distances are roughly true, and
 * divided by `aspect` (the label's width over its height), so a wide label
 * looks for horizontal room rather than a round space.
 */
export function polygonLabelPoint(rings, { aspect = 1, precision = 0.002 } = {}) {
  const outer = rings[0];
  const [, s, , n] = ringBox(outer);
  const k = (Math.cos((((s + n) / 2) * Math.PI) / 180) || 1) / aspect;
  const rs = rings.map((r) => r.map(([x, y]) => [x * k, y]));
  const [w, , e] = ringBox(rs[0]);
  const size = Math.min(e - w, n - s);
  if (!(size > 0)) return outer[0];
  const eps = Math.max(e - w, n - s) * precision;

  // Distance from p to the nearest edge: positive inside, negative outside.
  const dist = (p) => {
    let d = Infinity;
    for (const r of rs) for (let i = 0; i < r.length - 1; i++) d = Math.min(d, segDist2(p, r[i], r[i + 1], 1));
    const inside = inRing(p, rs[0]) && !rs.slice(1).some((h) => inRing(p, h));
    return (inside ? 1 : -1) * Math.sqrt(d);
  };
  // A cell: centre, half its side, distance at the centre, and the best any
  // point in it could do.
  const cell = (x, y, h) => {
    const d = dist([x, y]);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };

  // A max-heap of cells by `max`.
  const heap = [];
  const push = (c) => {
    heap.push(c);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p].max >= heap[i].max) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].max > heap[m].max) m = l;
        if (r < heap.length && heap[r].max > heap[m].max) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  const h = size / 2;
  for (let x = w; x < e; x += size) for (let y = s; y < n; y += size) push(cell(x + h, y + h, h));
  // Start from the centre of the box and the centroid-ish centre of the outer ring's vertices.
  let best = cell((w + e) / 2, (s + n) / 2, 0);
  let sx = 0, sy = 0;
  for (const [x, y] of rs[0]) { sx += x; sy += y; }
  const avg = cell(sx / rs[0].length, sy / rs[0].length, 0);
  if (avg.d > best.d) best = avg;
  while (heap.length) {
    const c = pop();
    if (c.d > best.d) best = c;
    if (c.max - best.d <= eps) continue;
    const q = c.h / 2;
    for (const [dx, dy] of [[-q, -q], [q, -q], [-q, q], [q, q]]) push(cell(c.x + dx, c.y + dy, q));
  }
  return best.d > 0 ? [best.x / k, best.y] : outer[0];
}

// The middle vertex of a feature's longest line part.
function lineMiddle(lines) {
  const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
  return longest[Math.floor(longest.length / 2)];
}

// A ring cut to a box [w, s, e, n] (Sutherland-Hodgman), closed; null if nothing is left.
export function clipRing(ring, [w, s, e, n]) {
  let pts = ring.slice(0, -1);
  const edges = [
    [(p) => p[0] >= w, (a, b) => [w, a[1] + ((b[1] - a[1]) * (w - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= e, (a, b) => [e, a[1] + ((b[1] - a[1]) * (e - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= s, (a, b) => [a[0] + ((b[0] - a[0]) * (s - a[1])) / (b[1] - a[1]), s]],
    [(p) => p[1] <= n, (a, b) => [a[0] + ((b[0] - a[0]) * (n - a[1])) / (b[1] - a[1]), n]],
  ];
  for (const [inside, cut] of edges) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i];
      if (inside(b)) {
        if (!inside(a)) out.push(cut(a, b));
        out.push(b);
      } else if (inside(a)) out.push(cut(a, b));
    }
    pts = out;
    if (pts.length < 3) return null;
  }
  return [...pts, pts[0]];
}

// Width over height of a label as drawn (13px text, wrapped at about 14
// characters, as the map's text-max-width does).
function labelAspect(name) {
  const lines = Math.ceil(name.length / 14);
  return Math.max(1, Math.min(6, (Math.min(name.length, 14) * 7.2) / (lines * 15.6)));
}

/**
 * One label point per named feature: { coordinates, name, kind, ref } where kind
 * is "point", "area" or "line"; and per unnamed one with a stand-in name,
 * marked standIn (with standInRef, the thing it's named after). Lines also keep their geometry in `line`,
 * for labels drawn along them. With `view` ([w, s, e, n], what the map
 * shows), areas are labelled in their part inside it, and areas outside it
 * aren't labelled.
 */
export function labelPoints(fc, { view } = {}) {
  const out = [];
  const backdrop = backdropAreas(fc);
  for (const f of fc?.features || []) {
    const own = labelText(f.properties);
    // (Not a stand-in from its streets: those are on the map already.)
    const name = own || (f.properties._standinNear ? "" : standInText(f.properties));
    const g = f.geometry;
    if (!name || !g) continue;
    const standIn = own ? {} : { standIn: true, ...(f.properties._standinRef ? { standInRef: f.properties._standinRef } : {}) };
    const color = ownColor(f.properties);
    // Each label points to its feature ("way/123"), so hovering it can stand
    // for hovering the feature.
    const ref = f.properties?.["@type"] && `${f.properties["@type"]}/${f.properties["@id"]}`;
    const push = (o) => out.push({ ...o, ref, ...(color ? { color } : {}), ...standIn });
    if (g.type === "Point") push({ name, kind: "point", coordinates: g.coordinates });
    else if (g.type === "MultiPoint") for (const c of g.coordinates) push({ name, kind: "point", coordinates: c });
    else if (g.type === "Polygon" || g.type === "MultiPolygon") {
      if (backdrop) continue;
      let polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      if (view) {
        polys = polys.map(([outer, ...holes]) => {
          const o = clipRing(outer, view);
          return o && [o, ...holes.map((h) => clipRing(h, view)).filter(Boolean)];
        }).filter(Boolean);
        if (!polys.length) continue;
      }
      const biggest = polys.reduce((a, b) => (ringArea(b[0]) > ringArea(a[0]) ? b : a));
      push({ name, kind: "area", coordinates: polygonLabelPoint(biggest, { aspect: labelAspect(name) }) });
    } else if (g.type === "LineString" || g.type === "MultiLineString") {
      const lines = g.type === "LineString" ? [g.coordinates] : mergeLines(g.coordinates);
      const line = lines.length === 1 ? { type: "LineString", coordinates: lines[0] } : { type: "MultiLineString", coordinates: lines };
      push({ name, kind: "line", coordinates: lineMiddle(lines), line });
    }
  }
  return out;
}

/** Labels as GeoJSON for MapLibre: points for points and areas, lines for lines. */
export function labelGeoJSON(fc, opts) {
  return {
    type: "FeatureCollection",
    features: labelPoints(fc, opts).map((l) => ({
      type: "Feature",
      properties: { _text: l.name, _kind: l.kind, ...(l.ref ? { _ref: l.ref } : {}), ...(l.color ? { _lcolor: labelColor(l.color) } : {}), ...(l.standIn ? { _standin: true, ...(l.standInRef ? { _standinRef: l.standInRef } : {}) } : {}) },
      geometry: l.kind === "line" ? l.line : { type: "Point", coordinates: l.coordinates },
    })),
  };
}

/** A layer's colour darkened for text, so light colours stay readable. */
export function labelColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#333333";
  const n = parseInt(m[1], 16);
  return "#" + [16, 8, 0].map((s) => Math.round(((n >> s) & 255) * 0.55).toString(16).padStart(2, "0")).join("");
}
