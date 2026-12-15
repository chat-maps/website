// SPDX-License-Identifier: AGPL-3.0-only
// GeoDesk coordinates -> GeoJSON geometry, including multipolygon ring
// assembly from member ways.

import { lonFromX, latFromY } from "./mercator.js";

const round7 = (v) => Math.round(v * 1e7) / 1e7;
const toLonLat = (x, y) => [round7(lonFromX(x)), round7(latFromY(y))];

export function pointGeometry(x, y) {
  return { type: "Point", coordinates: toLonLat(x, y) };
}

function lineCoords(c) {
  const out = new Array(c.length / 2);
  for (let i = 0; i < c.length; i += 2) out[i / 2] = toLonLat(c[i], c[i + 1]);
  return out;
}

const isClosed = (c) => c.length >= 8 && c[0] === c[c.length - 2] && c[1] === c[c.length - 1];

// GeoDesk stores area ways without the repeated closing vertex.
export function wayCoords(way) {
  const c = way.coords;
  if (!way.area || c.length < 6 || isClosed(c)) return c;
  const out = new Float64Array(c.length + 2);
  out.set(c);
  out[c.length] = c[0];
  out[c.length + 1] = c[1];
  return out;
}

export function wayGeometry(way) {
  const c = wayCoords(way);
  if (way.area && isClosed(c)) {
    return { type: "Polygon", coordinates: [orient(lineCoords(c), true)] };
  }
  return { type: "LineString", coordinates: lineCoords(c) };
}

// Lines from member ways and points from member nodes, for non-area relations
// (routes and the like).
export function collectionGeometry(lines, points) {
  if (lines.length) {
    return { type: "MultiLineString", coordinates: lines.map(lineCoords) };
  }
  if (points.length) {
    return { type: "MultiPoint", coordinates: points.map(([x, y]) => toLonLat(x, y)) };
  }
  return null;
}

// Assemble outer/inner rings from way coordinate arrays (Float64Array of x,y).
// Returns { geometry, incomplete, whole } where incomplete counts unclosed chains,
// and whole says of each ring (in order) whether it is one closed way.
export function areaGeometry(outerWays, innerWays) {
  const outer = assembleRings(outerWays);
  const inner = assembleRings(innerWays);
  if (!outer.rings.length) return { geometry: null, incomplete: outer.open + inner.open, whole: [] };

  const polys = outer.rings.map((ring, i) => ({ ring, whole: i < outer.closed, area: Math.abs(signedArea(ring)), holes: [] }));
  // Smallest containing outer gets the hole.
  polys.sort((a, b) => a.area - b.area);
  inner.rings.forEach((hole, i) => {
    const p = polys.find((poly) => pointInRing(hole[0], hole[1], poly.ring));
    if (p) p.holes.push({ hole, whole: i < inner.closed });
  });
  const coordinates = polys.map((p) => [
    orient(lineCoords(p.ring), true),
    ...p.holes.map((h) => orient(lineCoords(h.hole), false)),
  ]);
  const whole = polys.flatMap((p) => [p.whole, ...p.holes.map((h) => h.whole)]);
  const geometry =
    coordinates.length === 1
      ? { type: "Polygon", coordinates: coordinates[0] }
      : { type: "MultiPolygon", coordinates };
  return { geometry, incomplete: outer.open + inner.open, whole };
}

// Join way segments end to end into closed rings. Endpoints are exact int
// coordinates, so string keys are reliable. The first `closed` rings are closed ways.
function assembleRings(ways) {
  const rings = [];
  let open = 0;
  const pending = [];
  for (const c of ways) {
    if (c.length < 4) continue;
    if (isClosed(c)) rings.push(c);
    else pending.push(Array.from(c));
  }
  const closed = rings.length;
  const key = (a, i) => a[i] + "," + a[i + 1];
  while (pending.length) {
    let chain = pending.pop();
    let grew = true;
    while (!isClosed(chain) && grew) {
      grew = false;
      const endKey = key(chain, chain.length - 2);
      for (let i = 0; i < pending.length; i++) {
        const seg = pending[i];
        if (key(seg, 0) === endKey) {
          chain = chain.concat(seg.slice(2));
        } else if (key(seg, seg.length - 2) === endKey) {
          chain = chain.concat(reversePairs(seg).slice(2));
        } else continue;
        pending.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (isClosed(chain)) rings.push(chain);
    else open++;
  }
  return { rings, open, closed };
}

function reversePairs(a) {
  const out = new Array(a.length);
  for (let i = 0; i < a.length; i += 2) {
    out[a.length - 2 - i] = a[i];
    out[a.length - 1 - i] = a[i + 1];
  }
  return out;
}

function signedArea(c) {
  let s = 0;
  for (let i = 0; i + 3 < c.length; i += 2) s += c[i] * c[i + 3] - c[i + 2] * c[i + 1];
  return s / 2;
}

function pointInRing(x, y, c) {
  let inside = false;
  for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2) {
    const xi = c[i], yi = c[i + 1], xj = c[j], yj = c[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// RFC 7946: exterior rings counterclockwise, holes clockwise.
function orient(ring, ccw) {
  let s = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return s > 0 === ccw ? ring : ring.reverse();
}
