import { pathTo } from "./routing.js";

// How far things are from the pins (js/map/core/pins.js): walking, along paths
// and streets (js/map/core/routing.js), where the walk is worked out; else as
// the crow flies. To the nearest part of a thing (a park's edge, a trail's
// nearest stretch), none from inside it. For the layer's panel: sorted by it, and the distance
// on each row ("650 m", or "400 m from 35 Dekay St" with several pins).
// Issue #6.

const R = 6371008.8; // metres: the Earth's mean radius

// Metres east and north of `o`, for points near it: flat enough within a city.
const project = (o) => {
  const kx = (Math.PI / 180) * R * Math.cos((o[1] * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  return (p) => [(p[0] - o[0]) * kx, (p[1] - o[1]) * ky];
};

// From the origin to the segment a–b (already projected).
function toSegment(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len)) : 0;
  return Math.hypot(a[0] + t * dx, a[1] + t * dy);
}
const toLine = (pts) => (pts.length === 1 ? Math.hypot(...pts[0]) : pts.slice(1).reduce((m, b, i) => Math.min(m, toSegment(pts[i], b)), Infinity));
// Whether the origin is inside a polygon's rings (outer ring, then holes): an odd count of crossings.
function inside(rings) {
  let n = 0;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > 0 !== yj > 0 && 0 < ((xj - xi) * -yi) / (yj - yi) + xi) n++;
  }
  return n % 2 === 1;
}

/** Metres from `point` ([lng, lat]) to the nearest part of a GeoJSON geometry; 0 inside an area. */
export function distanceTo(point, g) {
  if (!g) return Infinity;
  const p = project(point);
  const line = (cs) => toLine(cs.map(p));
  const polygon = (rings) => { const rs = rings.map((r) => r.map(p)); return inside(rs) ? 0 : Math.min(...rs.map(toLine)); };
  switch (g.type) {
    case "Point": return line([g.coordinates]);
    case "MultiPoint": return line(g.coordinates);
    case "LineString": return line(g.coordinates);
    case "MultiLineString": return Math.min(...g.coordinates.map(line));
    case "Polygon": return polygon(g.coordinates);
    case "MultiPolygon": return Math.min(...g.coordinates.map(polygon));
    case "GeometryCollection": return Math.min(Infinity, ...g.geometries.map((x) => distanceTo(point, x)));
    default: return Infinity;
  }
}

/**
 * The nearest pin to a thing (its features; those inside the area, where
 * any are): { pin (its index), metres }, or null without pins.
 */
export function nearestPin(features, pins = []) {
  if (!pins.length) return null;
  const inArea = features.filter((f) => !f.properties?._outside);
  const fs = inArea.length ? inArea : features;
  let best = null;
  pins.forEach((pin, i) => {
    const m = Math.min(...fs.map((f) => distanceTo([pin.lng, pin.lat], f.geometry)));
    if (!best || m < best.metres) best = { pin: i, metres: m };
  });
  return best;
}

/**
 * The nearest pin to a thing on foot: walks[i] is pin i's search
 * ({ graph, run }: js/map/core/routing.js), null while it's worked out, or
 * { failed: true }. { pin, metres, how: "walk" | "crow" (no walk found
 * to it: as the crow flies) | "pending" (as the crow flies, for now) }, or
 * null without pins. A walk also has walk (the pin's search), to and point
 * (walkTo's), for drawing the way there.
 */
export function nearestWalk(features, pins = [], walks = [], walkTo) {
  if (!pins.length) return null;
  const inArea = features.filter((f) => !f.properties?._outside);
  const fs = inArea.length ? inArea : features;
  let best = null;
  pins.forEach((pin, i) => {
    const crow = Math.min(...fs.map((f) => distanceTo([pin.lng, pin.lat], f.geometry)));
    const w = walks[i];
    let c;
    if (crow === 0) c = { pin: i, metres: 0, how: "walk" }; // the pin is in it
    else if (!w) c = { pin: i, metres: crow, how: "pending" };
    else if (w.failed || !w.run) c = { pin: i, metres: crow, how: "crow" };
    else {
      // The nearest of its parts on foot: with the walk, to draw the way there (js/map/core/routing.js pathTo).
      const ws = fs.map((f) => walkTo(w.graph, w.run, f.geometry)).filter(Boolean);
      const near = ws.reduce((a, b) => (b.metres < a.metres ? b : a), ws[0]);
      c = near ? { pin: i, metres: near.metres, how: "walk", walk: w, to: near.to, point: near.point } : { pin: i, metres: crow, how: "crow" };
    }
    if (!best || c.metres < best.metres) best = c;
  });
  return best;
}

/** The way from the pin to a thing, for a walk nearestWalk found: [lng, lat] points, or null. */
export function walkLine(pins, near) {
  if (near?.how !== "walk" || !near.walk) return null;
  const pin = pins[near.pin];
  return [[pin.lng, pin.lat], ...pathTo(near.walk.graph, near.walk.run, near.to), near.point];
}
