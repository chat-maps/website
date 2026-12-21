// SPDX-License-Identifier: AGPL-3.0-only
// A relation's shape from its members' (#646), for packs built from #654 till its undo, whose
// relations kept none of their own (planet-20261220a): the packs since keep them again.
// An area (type=multipolygon or boundary): its outer and inner ways joined end to end
// into rings, each inner in the outer it's in. Else (a route, a route_master, …): its
// ways' lines, and its member relations' (as far as `depth`), as one MultiLineString;
// with no line, its nodes' points. Members not given (outside the tiles read, say) are
// left out: the shape is what's there, and `missing` says how many.

const AREA_TYPES = new Set(["multipolygon", "boundary"]);
const OUTER = new Set(["outer", ""]);

export const isArea = (tags) => AREA_TYPES.has(tags?.type);

// The themes (js/goblin/themes.js THEMES' bits, poi's pieces' too) a relation's members
// may be in: any but addresses' and points', and buildings' only for a building's. (Its
// untagged ones are in its own, poi's in land's: goblin-rs themed. Its tagged ones in
// theirs: a boundary's ways are often boundaries, rivers or roads themselves.)
const BUILDINGS = 1 << 1, ADDRESSES = 1 << 2, POINTS = 1 << 3;
export function memberThemes(tags) {
  const building = (tags?.building && tags.building !== "no") || tags?.["building:part"];
  return ~(ADDRESSES | POINTS | (building ? 0 : BUILDINGS));
}

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const keyOf = (p) => `${p[0]},${p[1]}`;

// A ring's area, signed (+: anticlockwise).
function signed(ring) {
  let a = 0;
  for (let i = 1; i < ring.length; i++) a += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  return a / 2;
}
const orient = (ring, ccw) => ((signed(ring) > 0) === ccw ? ring : [...ring].reverse());

function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Lines joined end to end (either way round) into closed rings; a line that closes
 *  no ring is left out (in `open`, if given). */
export function joinRings(lines, left = null) {
  const rings = [];
  const open = [];
  for (const l of lines) {
    if (l.length < 2) continue;
    if (l.length >= 4 && same(l[0], l[l.length - 1])) rings.push(l);
    else open.push(l);
  }
  const at = new Map(); // an end's key -> the open lines ending there
  const add = (k, i) => { const a = at.get(k); if (a) a.push(i); else at.set(k, [i]); };
  open.forEach((l, i) => { add(keyOf(l[0]), i); add(keyOf(l[l.length - 1]), i); });
  const used = new Array(open.length).fill(false);
  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const ring = [...open[i]];
    for (;;) {
      if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) { rings.push(ring); break; }
      const end = ring[ring.length - 1];
      const next = (at.get(keyOf(end)) || []).find((j) => !used[j]);
      if (next === undefined) { left?.push(ring); break; } // (never closes: left out)
      used[next] = true;
      const l = open[next];
      const seg = same(l[0], end) ? l : [...l].reverse();
      for (let k = 1; k < seg.length; k++) ring.push(seg[k]);
    }
  }
  return rings;
}

/** Outer and inner rings as a Polygon or MultiPolygon (null: no outer): each inner in
 *  the smallest outer its first point is in. */
export function polygonOf(outers, inners) {
  if (!outers.length) return null;
  const polys = outers.map((r) => [orient(r, true)]);
  const areas = outers.map((r) => Math.abs(signed(r)));
  for (const r of inners) {
    let best = -1;
    for (let i = 0; i < outers.length; i++) if (inRing(r[0], outers[i]) && (best < 0 || areas[i] < areas[best])) best = i;
    if (best >= 0) polys[best].push(orient(r, false));
  }
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}

// A way's lines (a line's, or a polygon's rings).
function linesOf(g) {
  if (!g) return [];
  switch (g.type) {
    case "LineString": return [g.coordinates];
    case "Polygon": case "MultiLineString": return g.coordinates;
    case "MultiPolygon": return g.coordinates.flat();
    default: return [];
  }
}

/** A relation's shape: r ({ tags, m }), its members' shapes from shapeOf("w", id) (and
 *  member relations' records from shapeOf("r", id), a node's point from shapeOf("n", id)).
 *  { geometry (null: none), missing }. */
export function relationShape(r, shapeOf, depth = 2) {
  let missing = 0;
  if (isArea(r.tags)) {
    const outer = [], inner = [];
    for (const [t, id, role] of r.m || []) {
      if (t !== "w" || !(OUTER.has(role || "") || role === "inner")) continue;
      const g = shapeOf("w", id);
      if (!g) { missing++; continue; }
      (role === "inner" ? inner : outer).push(...linesOf(g));
    }
    // (Its members not all there, its outline doesn't close: what there is of it, as lines.)
    const open = [];
    const poly = polygonOf(joinRings(outer, open), joinRings(inner));
    if (poly || !open.length) return { geometry: poly, missing };
    return { geometry: open.length === 1 ? { type: "LineString", coordinates: open[0] } : { type: "MultiLineString", coordinates: open }, missing };
  }
  const lines = [], points = [];
  const walk = (rel, d, seen) => {
    for (const [t, id] of rel.m || []) {
      if (t === "w") {
        const g = shapeOf("w", id);
        if (g) lines.push(...linesOf(g)); else missing++;
      } else if (t === "n") {
        const p = shapeOf("n", id);
        if (p) points.push(p);
      } else if (d > 0 && !seen.has(id)) {
        const child = shapeOf("r", id);
        if (child) { seen.add(id); walk(child, d - 1, seen); } else missing++;
      }
    }
  };
  walk(r, depth, new Set([r.id]));
  if (lines.length) return { geometry: lines.length === 1 ? { type: "LineString", coordinates: lines[0] } : { type: "MultiLineString", coordinates: lines }, missing };
  if (points.length) return { geometry: { type: "MultiPoint", coordinates: points }, missing };
  return { geometry: null, missing };
}
