// SPDX-License-Identifier: AGPL-3.0-only
// A crowded layer's dots, zoomed out: Germany's 10,000 nature reserves drew over each other
// till there was more white rim than red. Each thing drawn as a dot (a point, or an area too
// small to see) is given the zoom it shows from, `_from`: at each zoom, the biggest first,
// those not nearly on top of one already shown. One that shows still does further in, so
// they come back as the map is zoomed in, by the map's own filter (SHOWN): nothing is sent
// again. All of them are still in the layer: its count, its list, what's exported.
// Pure functions, no DOM.

import { markerSize } from "./markers.js";

// Layers with fewer things than this show them all.
export const MANY = 1000;
// How far apart, in pixels at a whole zoom (up to twice that before the next).
const APART = 2.2;
// From this zoom, all of them.
export const ALL_FROM = 14;
// An area this big at a whole zoom may be drawn as itself before the next: never left out.
const SHAPE = markerSize(0) / 2;

/** Whether what a layer draws is thinned: not where each dot says something of its own (its
 *  colour, a dot density's so many people), nor areas that tile the map. */
export const thins = (style) => !style?.colorBy && !style?.dots && !style?.heat && !style?.shade;

/** The map's filter for what shows at its zoom. */
export const SHOWN = ["<=", ["coalesce", ["get", "_from"], 0], ["zoom"]];

const mercator = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

// Where a shape's dot is and how big it is, from 0 to 1 across the world; null for a line.
// (Kept: a layer's drawn as it's first read and again once whole.)
const dots = new WeakMap();
function dotOf(g) {
  if (!dots.has(g)) dots.set(g, placeOf(g));
  return dots.get(g);
}
function placeOf(g) {
  if (g.type === "Point") return { x: (g.coordinates[0] + 180) / 360, y: mercator(g.coordinates[1]), size: 0 };
  if (g.type !== "Polygon" && g.type !== "MultiPolygon") return null;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((q) => q[0])) for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const top = mercator(n), bottom = mercator(s);
  // (Its middle as markers.js has it.)
  return { x: ((w + e) / 2 + 180) / 360, y: mercator((s + n) / 2), size: Math.max((e - w) / 360, bottom - top) };
}

// An order for things of one size that has nothing to do with where they are, the same each time.
const shuffled = (id) => Math.imul(Math.imul(id ^ (id >>> 15), 0x2c1b3c6d) ^ (id >>> 12), 0x297a2d39) >>> 0;

/** Sets `_from` on a layer's features, in place (none: always shown). */
export function thin(fc) {
  for (const f of fc.features) if (f.properties?._from !== undefined) delete f.properties._from;
  if (fc.features.length < MANY) return fc;
  let left = [];
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (const f of fc.features) {
    const d = f.geometry && !f.properties?._outside && !f.properties?._hidden && dotOf(f.geometry);
    if (!d) continue;
    left.push(Object.assign({}, d, { f, order: shuffled(Number(f.properties["@id"]) || left.length) }));
    x0 = Math.min(x0, d.x); x1 = Math.max(x1, d.x); y0 = Math.min(y0, d.y); y1 = Math.max(y1, d.y);
  }
  if (left.length < MANY) return fc;
  left.sort((a, b) => b.size - a.size || a.order - b.order);
  // From a zoom that has the whole layer in a small part of the screen: further out, as there.
  const first = Math.min(ALL_FROM - 1, Math.max(0, Math.floor(Math.log2(1 / Math.max(x1 - x0, y1 - y0, 1e-9))) - 1));
  const shown = [];
  // The dots shown, by the cell each is in: cells hashed to a slot, each slot's dots in a chain.
  const slots = 2 ** Math.ceil(Math.log2(left.length * 2)), head = new Int32Array(slots), chain = new Int32Array(left.length + 1);
  const slot = (cx, cy) => (Math.imul(cx, 0x9e3779b1) ^ Math.imul(cy, 0x85ebca6b)) >>> 0 & (slots - 1);
  left.forEach((d, i) => { d.n = i + 1; });
  const byN = [null, ...left];
  for (let zoom = first; zoom < ALL_FROM && left.length; zoom++) {
    const px = 512 * 2 ** zoom, cell = APART / px;
    head.fill(0);
    const put = (d) => { const k = slot(Math.floor(d.x / cell), Math.floor(d.y / cell)); chain[d.n] = head[k]; head[k] = d.n; };
    const free = (d) => {
      const cx = Math.floor(d.x / cell), cy = Math.floor(d.y / cell);
      for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
        for (let n = head[slot(x, y)]; n; n = chain[n]) { const o = byN[n]; if ((o.x - d.x) ** 2 + (o.y - d.y) ** 2 < cell * cell) return false; }
      }
      return true;
    };
    const shape = (d) => d.size * px >= SHAPE;
    for (const d of shown) if (!shape(d)) put(d);
    const next = [];
    for (const d of left) {
      if (!shape(d)) {
        if (!free(d)) { next.push(d); continue; }
        put(d);
      }
      if (zoom > first) d.f.properties._from = zoom;
      shown.push(d);
    }
    left = next;
  }
  for (const d of left) d.f.properties._from = ALL_FROM;
  return fc;
}
