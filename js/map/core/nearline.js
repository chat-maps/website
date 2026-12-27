// SPDX-License-Identifier: AGPL-3.0-only
// The line nearest a point, of a layer's own shapes: for routes the map draws only the streets
// of (js/main.js featureAt). Pure functions, no DOM.

const partsOf = (g) => (g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : []);

// Each shape's parts' boxes, worked out once.
const boxes = new WeakMap();
function boxesOf(g) {
  let had = boxes.get(g);
  if (!had) {
    had = partsOf(g).map((part) => {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of part) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
      return b;
    });
    boxes.set(g, had);
  }
  return had;
}

/** How far a shape's lines are from a point [lon, lat], in degrees of longitude there;
 *  Infinity when it's further than `reach`. */
export function lineDistance(g, [x, y], reach) {
  // (A degree of latitude is more of the map than one of longitude, by 1 / cos.)
  const k = 1 / Math.max(0.01, Math.cos((y * Math.PI) / 180)), up = reach / k;
  let best = reach * reach, found = false;
  const bs = boxesOf(g);
  partsOf(g).forEach((part, p) => {
    const [w, s, e, n] = bs[p];
    if (x < w - reach || x > e + reach || y < s - up || y > n + up) return;
    let ax = part[0][0] - x, ay = (part[0][1] - y) * k;
    for (let i = 1; i < part.length; i++) {
      const bx = part[i][0] - x, by = (part[i][1] - y) * k;
      if (!((ax > reach && bx > reach) || (ax < -reach && bx < -reach) || (ay > reach && by > reach) || (ay < -reach && by < -reach))) {
        const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
        const d = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
        if (d <= best) { best = d; found = true; }
      }
      ax = bx; ay = by;
    }
  });
  return found ? Math.sqrt(best) : Infinity;
}

/** The feature whose lines are nearest a point, within `reach`; of those on the same street,
 *  the last (drawn on top). Parts outside the area, and what's hidden, aren't found. */
export function nearestLine(features, point, reach) {
  let best = null, at = reach;
  for (const f of features) {
    if (f.properties?._outside || f.properties?._hidden) continue;
    const d = lineDistance(f.geometry, point, at);
    if (d <= at) { at = d; best = f; }
  }
  return best;
}
