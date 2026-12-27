// SPDX-License-Identifier: AGPL-3.0-only
// What a big layer takes to the map: its shapes with only the detail the zoom can show.
// Germany's nature reserves are 1.2 million corners, 48 MB each time they're sent, though
// zoomed out nearly all of them are smaller than a dot. Every feature goes, once, with the
// detail to see the whole layer at once, those too small to see as their box. Zoomed in,
// only the shapes round the view that need more are sent again (moreDetail; js/main.js
// detailView). The layer's own data (lists, areas, exports) is never changed.
// The SQL page's map does the same with a big result (js/sqlpage/sql.js, #984): both pages
// use it, so it's in js/pages, which imports from neither (test/layers.test.mjs).
// Pure functions, no DOM.

// Layers with fewer corners than this go as they are.
export const BIG = 100000;
// How far, in the map's pixels at the detail's zoom, a line may be from where it was
// (as MapLibre's own simplifying as it cuts its tiles).
const TOLERANCE = 0.375;

const pxPerDegree = (zoom) => (512 * 2 ** zoom) / 360;
const isLine = (g) => g?.type === "LineString" || g?.type === "MultiLineString";
const isArea = (g) => g?.type === "Polygon" || g?.type === "MultiPolygon";
const linesOf = (g) => (g.type === "LineString" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates.flat() : g.coordinates);

// Each shape's box and how many corners it has; and what the map was first sent of it (first).
const facts = new WeakMap();
function factsOf(g) {
  let k = facts.get(g);
  if (k) return k;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity, corners = 0;
  for (const r of linesOf(g)) {
    corners += r.length;
    for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  }
  facts.set(g, (k = { box: [w, s, e, n], corners }));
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
  if (k.corners < 6 || zoom === Infinity) return g;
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
  return out;
}

const shaped = (g) => isLine(g) || isArea(g);

/** The zoom whose detail a layer's first sent with: enough to see all of it at once. */
export function firstZoom(fc) {
  const all = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { geometry: g } of fc.features) {
    if (!shaped(g)) continue;
    const { box } = factsOf(g);
    for (const i of [0, 1]) { all[i] = Math.min(all[i], box[i]); all[i + 2] = Math.max(all[i + 2], box[i + 2]); }
  }
  // (All of it about a screen across, and room to zoom in a little.)
  return Math.max(0, Math.floor(Math.log2(1000 / Math.max(all[2] - all[0], all[3] - all[1], 1e-6) / pxPerDegree(0)))) + 2;
}

/** A FeatureCollection with the detail `zoom` can show, each feature numbered (id), for
 *  moreDetail's updates. The same each time, whatever detail has been added since. */
export function inDetail(fc, zoom) {
  return {
    ...fc,
    features: fc.features.map((f, id) => {
      const g = f.geometry;
      if (!shaped(g)) return { ...f, id };
      const k = factsOf(g);
      if (k.first?.zoom !== zoom) k.first = { zoom, shape: shapeAt(g, zoom) };
      return { ...f, id, geometry: k.first.shape };
    }),
  };
}

/** What's been sent of a layer (inDetail's at `zoom`): each feature's shape, the zoom whose
 *  detail it has, and how many corners. */
export const sentDetail = (fc, zoom) => ({ zoom, shapes: fc.features.map((f) => f.geometry), at: fc.features.map(() => zoom), corners: fc.features.map((f) => (shaped(f.geometry) ? factsOf(factsOf(f.geometry).first.shape).corners : 0)) });

/** A layer's features past those sent of it, now sent too: them, as inDetail has them. */
export function addDetail(fc, sent) {
  const from = sent.shapes.length, { features } = inDetail({ features: fc.features.slice(from) }, sent.zoom);
  const more = sentDetail({ features: fc.features.slice(from) }, sent.zoom);
  for (const k of ["shapes", "at", "corners"]) sent[k].push(...more[k]);
  return features.map((f, i) => ({ ...f, id: from + i }));
}

// About how many corners go to the map in one go: packing them for its worker holds the page
// up (a tenth of a second for these), but the worker makes the whole layer again for each go.
const BATCH = 150000;
/** What to remove (ids), add (features) and send again (moreDetail's), as MapLibre's
 *  updateData takes them, a batch at a time. */
export function* inBatches(remove, add, update) {
  let batch = { remove, add: [], update: [] }, n = 0;
  for (const [to, list, shape] of [["add", add, (f) => f.geometry], ["update", update, (u) => u.newGeometry]]) for (const one of list) {
    const g = shape(one), { corners } = shaped(g) ? factsOf(g) : { corners: 1 };
    if (n && n + corners > BATCH) { yield batch; batch = { remove: [], add: [], update: [] }; n = 0; }
    batch[to].push(one);
    n += corners;
  }
  if (n || batch.remove.length || batch.add.length || batch.update.length) yield batch;
}

/** The shapes to send again for a view [w, s, e, n] at a zoom: those in it, or half a view
 *  round it, whose detail isn't enough there (`sent`, brought up to date), as MapLibre's
 *  updateData takes them. */
export function moreDetail(fc, sent, [w, s, e, n], zoom) {
  const x = (e - w) / 2, y = (n - s) / 2, wanted = zoom > 13 ? Infinity : Math.floor(zoom) + 2;
  // (Past the date line: the box from the other side too.)
  const boxes = [0, 360, -360].map((d) => [w - x + d, s - y, e + x + d, n + y]);
  const out = [];
  fc.features.forEach((f, id) => {
    const g = f.geometry;
    if (!shaped(g)) return;
    // Its whole shape's come (js/map/core/coarse.js), in place of the outline sent.
    if (sent.shapes[id] !== g) {
      // (Where the old one's drawn counts as well as where this is: it's to go from there.)
      const old = factsOf(sent.shapes[id]);
      ((sent.drawn ??= [])[id] ??= []).push(old.box);
      factsOf(g).first = old.first;
      sent.shapes[id] = g;
      sent.at[id] = -1;
    }
    if (sent.at[id] >= zoom) return;
    const at = [factsOf(g).box, ...(sent.drawn?.[id] || [])];
    if (!boxes.some((v) => at.some((b) => b[0] <= v[2] && b[2] >= v[0] && b[1] <= v[3] && b[3] >= v[1]))) return;
    delete sent.drawn?.[id];
    const fresh = sent.at[id] === -1, shape = shapeAt(g, wanted), { corners } = factsOf(shape);
    sent.at[id] = wanted;
    // (No more corners than it has: it's all there.)
    if (corners === sent.corners[id] && !fresh && corners > 5) return;
    sent.corners[id] = corners;
    out.push({ id, newGeometry: shape });
  });
  return out;
}
