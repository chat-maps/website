// SPDX-License-Identifier: AGPL-3.0-only
// What a big layer takes to the map: its shapes with only the detail the zoom can show.
// Germany's nature reserves are 1.2 million corners, 48 MB each time they're sent, though
// zoomed out nearly all of them are smaller than a dot. Every feature still goes, those too
// small to see as their box: only corners are left out. Zoomed in, the layer goes again in
// more detail (js/main.js detailView). Its own data (lists, areas, exports) is never changed.
// Pure functions, no DOM.

// Layers with fewer corners than this go as they are: sending one again as the map is
// zoomed in would hold the page up for longer than it saves (Ontario's 46,000 parks: 245,000).
export const BIG = 500000;
// How far, in the map's pixels at the detail's zoom, a line may be from where it was
// (as MapLibre's own simplifying as it cuts its tiles).
const TOLERANCE = 0.375;

const pxPerDegree = (zoom) => (512 * 2 ** zoom) / 360;
const isLine = (g) => g?.type === "LineString" || g?.type === "MultiLineString";
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const linesOf = (g) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates.flat() : g.coordinates);

// Each shape's box and how many corners it has; its simpler ones, by zoom.
const facts = new WeakMap();
function factsOf(g) {
  let k = facts.get(g);
  if (k) return k;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity, corners = 0;
  for (const r of linesOf(g)) {
    corners += r.length;
    for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  }
  facts.set(g, (k = { box: [w, s, e, n], corners, at: new Map() }));
  return k;
}

/** Whether a layer's shapes have enough corners to be worth sending simpler. */
export function manyCorners(fc) {
  let n = 0;
  for (const { geometry: g } of fc.features) if ((isLine(g) || isArea(g)) && (n += factsOf(g).corners) > BIG) return true;
  return false;
}

// Douglas and Peucker's: the corners further than `tol` from the line without them (in
// degrees of longitude at the line's own latitude, `kx` of them to one of latitude).
function simpler(r, tol, kx) {
  const n = r.length;
  if (n < 5) return r;
  const keep = new Uint8Array(n), todo = [0, n - 1];
  keep[0] = keep[n - 1] = 1;
  while (todo.length) {
    const z = todo.pop(), a = todo.pop();
    const ax = r[a][0] * kx, ay = r[a][1], dx = r[z][0] * kx - ax, dy = r[z][1] - ay, len = dx * dx + dy * dy;
    let far = tol * tol, at = 0;
    for (let i = a + 1; i < z; i++) {
      const px = r[i][0] * kx - ax, py = r[i][1] - ay;
      const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > far) { far = d; at = i; }
    }
    if (at) { keep[at] = 1; todo.push(a, at, at, z); }
  }
  return r.filter((_, i) => keep[i]);
}

const boxRing = ([w, s, e, n]) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
const boxOfRing = (r) => r.reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity]);

/** A shape with the detail `zoom` can show: never none of it, an area too small its box. */
export function shapeAt(g, zoom) {
  if (!isLine(g) && !isArea(g)) return g;
  const k = factsOf(g);
  if (k.corners < 6) return g;
  if (k.at.has(zoom)) return k.at.get(zoom);
  const [, s, , n] = k.box, kx = Math.cos((((s + n) / 2) * Math.PI) / 180);
  // (A degree of latitude is more pixels than one of longitude, by 1 / kx.)
  const px = pxPerDegree(zoom), tol = (TOLERANCE / px) * kx;
  const size = ([w, s, e, n]) => Math.max(e - w, (n - s) / kx) * px;
  const line = (r) => simpler(r, tol, kx);
  let out;
  if (g.type === "LineString") out = { type: g.type, coordinates: line(g.coordinates) };
  else if (g.type === "MultiLineString") out = { type: g.type, coordinates: g.coordinates.map(line) };
  else if (size(k.box) < 1) out = { type: "Polygon", coordinates: [boxRing(k.box)] };
  else {
    // Its parts and holes smaller than a pixel left out (all its parts that small: the first kept).
    const polygon = (rings) => {
      const kept = rings.filter((r, i) => !i || size(boxOfRing(r)) >= 1).map((r) => { const q = line(r); return q.length < 4 ? boxRing(boxOfRing(r)) : q; });
      return kept;
    };
    if (g.type === "Polygon") out = { type: g.type, coordinates: polygon(g.coordinates) };
    else {
      const parts = g.coordinates.filter((p) => size(boxOfRing(p[0])) >= 1);
      out = { type: g.type, coordinates: (parts.length ? parts : g.coordinates).map(polygon) };
    }
  }
  k.at.clear(); // (the last one's: a layer's detail only goes up)
  k.at.set(zoom, out);
  return out;
}

/** The zoom whose detail to send (Infinity: all of it), given `was`, the last sent: that,
 *  while it's enough. It only ever goes up, and in few steps, as each sends the layer again. */
export function detailFor(was, zoom) {
  if (was !== undefined && zoom <= was) return was;
  if (was === undefined) return Math.floor(zoom) + 2;
  const next = Math.floor(zoom) + 4;
  return next > 12 ? Infinity : next;
}

/** A FeatureCollection with the detail `zoom` can show. */
export function inDetail(fc, zoom) {
  if (zoom === Infinity) return fc;
  return { ...fc, features: fc.features.map((f) => (f.geometry ? { ...f, geometry: shapeAt(f.geometry, zoom) } : f)) };
}
