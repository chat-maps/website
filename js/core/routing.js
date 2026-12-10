// Walking routes over OpenStreetMap's paths and streets, worked out in the
// browser: a graph from the ways (joined where they share a point: OSM
// ways meeting at a junction share its node), one search outward from a
// place (Dijkstra) that reaches everything near it at once, and the way
// to any one of them. Issue #58: walking distance from pins; also meant
// for drawing a route on the map by picking points.
//
// Distances are in metres, on a flat projection around the graph's middle:
// near enough within a city.

/** The ways people can walk on, as js/core/rules.js rules (the GOB query's filter). */
export const WALK_RULES = [
  {
    highway: ["footway", "path", "pedestrian", "steps", "living_street", "residential", "service", "unclassified", "road", "track", "cycleway", "bridleway",
      "tertiary", "tertiary_link", "secondary", "secondary_link", "primary", "primary_link"],
    foot: { not: ["no", "private"] },
    access: { not: ["no", "private"] },
  },
  // Any other road where walking is allowed by name (a trunk road's foot=yes).
  { highway: "*", foot: ["yes", "designated", "permissive"] },
];

const R = 6371008.8;
const CELL = 100; // metres: the side of a cell of the index of segments

/**
 * The graph of these line features (GeoJSON, as the GOB gives them):
 * { nodes, snap(point, within), lngLat(node) }; see distancesFrom, walkTo, route.
 */
export function buildGraph(features) {
  const lines = [];
  for (const f of features) {
    const g = f.geometry;
    if (g?.type === "LineString") lines.push(g.coordinates);
    else if (g?.type === "MultiLineString") lines.push(...g.coordinates);
  }
  // The projection: metres east and north of the middle.
  let n = 0, sx = 0, sy = 0;
  for (const l of lines) for (const p of l) { sx += p[0]; sy += p[1]; n++; }
  const lng0 = n ? sx / n : 0, lat0 = n ? sy / n : 0;
  const kx = (Math.PI / 180) * R * Math.cos((lat0 * Math.PI) / 180), ky = (Math.PI / 180) * R;
  const project = (p) => [(p[0] - lng0) * kx, (p[1] - lat0) * ky];

  const ids = new Map();
  const xs = [], ys = [], lngs = [], lats = [];
  const node = (p) => {
    const k = `${p[0]},${p[1]}`;
    let i = ids.get(k);
    if (i === undefined) {
      i = xs.length;
      ids.set(k, i);
      const [x, y] = project(p);
      xs.push(x); ys.push(y); lngs.push(p[0]); lats.push(p[1]);
    }
    return i;
  };
  const segs = []; // pairs of nodes
  for (const l of lines) {
    let prev = -1;
    for (const p of l) {
      const i = node(p);
      if (prev >= 0 && prev !== i) segs.push(prev, i);
      prev = i;
    }
  }
  const N = xs.length;
  const len = (a, b) => Math.hypot(xs[a] - xs[b], ys[a] - ys[b]);
  // Each node's neighbours (CSR): adjStart[i]..adjStart[i+1] in adjTo, adjLen.
  const degree = new Int32Array(N + 1);
  for (let s = 0; s < segs.length; s += 2) { degree[segs[s]]++; degree[segs[s + 1]]++; }
  const adjStart = new Int32Array(N + 1);
  for (let i = 0; i < N; i++) adjStart[i + 1] = adjStart[i] + degree[i];
  const fill = adjStart.slice(0, N);
  const adjTo = new Int32Array(adjStart[N]), adjLen = new Float64Array(adjStart[N]);
  for (let s = 0; s < segs.length; s += 2) {
    const a = segs[s], b = segs[s + 1], d = len(a, b);
    adjTo[fill[a]] = b; adjLen[fill[a]++] = d;
    adjTo[fill[b]] = a; adjLen[fill[b]++] = d;
  }
  // Segments by the cells they cross, to find the nearest to a point.
  const cells = new Map();
  const cellKey = (cx, cy) => cx * 1e6 + cy;
  for (let s = 0; s < segs.length; s += 2) {
    const a = segs[s], b = segs[s + 1];
    const x0 = Math.floor(Math.min(xs[a], xs[b]) / CELL), x1 = Math.floor(Math.max(xs[a], xs[b]) / CELL);
    const y0 = Math.floor(Math.min(ys[a], ys[b]) / CELL), y1 = Math.floor(Math.max(ys[a], ys[b]) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
      const k = cellKey(cx, cy);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(s);
    }
  }

  /**
   * The nearest point on a path to `p` ([lng, lat]), within `within` metres
   * (the rest of a walk, off the paths, is straight: across a car park, a field):
   * { a, b (the segment's nodes), t (how far along it, 0–1), len, off (metres from p), at ([lng, lat]) }, or null.
   */
  function snap(p, within = 1000) {
    const [x, y] = project(p);
    let best = null;
    const cx0 = Math.floor(x / CELL), cy0 = Math.floor(y / CELL);
    const look = (cx, cy) => {
      for (const s of cells.get(cellKey(cx, cy)) || []) {
        const a = segs[s], b = segs[s + 1];
        const dx = xs[b] - xs[a], dy = ys[b] - ys[a], L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((x - xs[a]) * dx + (y - ys[a]) * dy) / L)) : 0;
        const off = Math.hypot(x - (xs[a] + t * dx), y - (ys[a] + t * dy));
        if (off <= within && (!best || off < best.off)) best = { a, b, t, len: Math.sqrt(L), off };
      }
    };
    // Ring by ring outward, till the nearest found is nearer than any cell not yet looked in.
    for (let r = 0; r <= Math.ceil(within / CELL); r++) {
      for (let cx = cx0 - r; cx <= cx0 + r; cx++) for (let cy = cy0 - r; cy <= cy0 + r; cy++) if (Math.max(Math.abs(cx - cx0), Math.abs(cy - cy0)) === r) look(cx, cy);
      if (best && best.off <= r * CELL) break;
    }
    if (best) best.at = [lngs[best.a] + best.t * (lngs[best.b] - lngs[best.a]), lats[best.a] + best.t * (lats[best.b] - lats[best.a])];
    return best;
  }

  return { nodes: N, adjStart, adjTo, adjLen, snap, lngLat: (i) => [lngs[i], lats[i]] };
}

// A binary heap of [cost, node], cheapest first.
class Heap {
  constructor() { this.c = []; this.n = []; }
  get size() { return this.c.length; }
  push(cost, node) {
    const c = this.c, n = this.n;
    let i = c.length;
    c.push(cost); n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (c[p] <= cost) break;
      c[i] = c[p]; n[i] = n[p]; i = p;
    }
    c[i] = cost; n[i] = node;
  }
  pop() {
    const c = this.c, n = this.n, top = n[0], cost = c[0];
    const lc = c.pop(), ln = n.pop();
    if (c.length) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= c.length) break;
        if (k + 1 < c.length && c[k + 1] < c[k]) k++;
        if (c[k] >= lc) break;
        c[i] = c[k]; n[i] = n[k]; i = k;
      }
      c[i] = lc; n[i] = ln;
    }
    return [cost, top];
  }
}

/**
 * Walking distances from a place ([lng, lat]) to every node within `max`
 * metres: { dist (Float64Array; Infinity: not reached), prev (the node
 * before each on its way; -1: the start), from (where it joined the
 * paths: snap's) }, or null if no path is within `within` metres of it.
 */
export function distancesFrom(graph, point, { max = 3000, within = 1000 } = {}) {
  const from = graph.snap(point, within);
  if (!from) return null;
  const dist = new Float64Array(graph.nodes).fill(Infinity);
  const prev = new Int32Array(graph.nodes).fill(-1);
  const heap = new Heap();
  const start = (i, d) => { if (d < dist[i]) { dist[i] = d; heap.push(d, i); } };
  start(from.a, from.off + from.t * from.len);
  start(from.b, from.off + (1 - from.t) * from.len);
  const { adjStart, adjTo, adjLen } = graph;
  while (heap.size) {
    const [d, i] = heap.pop();
    if (d > dist[i]) continue;
    if (d > max) break;
    for (let k = adjStart[i]; k < adjStart[i + 1]; k++) {
      const j = adjTo[k], nd = d + adjLen[k];
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; heap.push(nd, j); }
    }
  }
  return { dist, prev, from, max };
}

// Points standing for a thing: a point's own; a line's or an outline's corners, at most `most`, spread along it.
function pointsOf(g, most = 40) {
  if (!g) return [];
  const spread = (cs) => (cs.length <= most ? cs : Array.from({ length: most }, (_, i) => cs[Math.floor((i * cs.length) / most)]));
  switch (g.type) {
    case "Point": return [g.coordinates];
    case "MultiPoint": return spread(g.coordinates);
    case "LineString": return spread(g.coordinates);
    case "MultiLineString": return spread(g.coordinates.flat());
    case "Polygon": return spread(g.coordinates[0]);
    case "MultiPolygon": return spread(g.coordinates.flatMap((p) => p[0]));
    default: return [];
  }
}

/**
 * The walk from a search's start (distancesFrom) to a thing (a GeoJSON
 * geometry), to the nearest of its points the search reached, within
 * `within` metres of a path: { metres, to (snap's, for the way there:
 * pathTo), point (the thing's point it walks to) }, or null if it didn't reach it. The way from the paths to the
 * thing, and from the start to the paths, is straight (snap's off).
 */
export function walkTo(graph, run, geometry, { within = 1000 } = {}) {
  let best = null;
  for (const p of pointsOf(geometry)) {
    const s = graph.snap(p, within);
    if (!s) continue;
    let d = Math.min(run.dist[s.a] + s.t * s.len, run.dist[s.b] + (1 - s.t) * s.len);
    // Both on the same stretch: straight along it.
    const f = run.from;
    if ((f.a === s.a && f.b === s.b) || (f.a === s.b && f.b === s.a)) d = Math.min(d, Math.abs((f.a === s.a ? f.t : 1 - f.t) - s.t) * s.len + f.off);
    d += s.off;
    if (d <= run.max && (!best || d < best.metres)) best = { metres: d, to: s, point: p };
  }
  return best;
}

/**
 * The way from a search's start to a place found by walkTo: the line's
 * points, [lng, lat] each, from the start to the end of the walk.
 */
export function pathTo(graph, run, to) {
  const { dist } = run;
  const viaA = dist[to.a] + to.t * to.len, viaB = dist[to.b] + (1 - to.t) * to.len;
  const nodes = [];
  for (let i = viaA <= viaB ? to.a : to.b; i >= 0; i = run.prev[i]) nodes.push(i);
  nodes.reverse();
  return [run.from.at, ...nodes.map(graph.lngLat), to.at];
}

/** The walk from one place to another ([lng, lat] each): { metres, line } or null. */
export function route(graph, from, to, opts = {}) {
  const run = distancesFrom(graph, from, { max: Infinity, ...opts });
  const end = run && walkTo(graph, run, { type: "Point", coordinates: to }, opts);
  return end ? { metres: end.metres, line: [from, ...pathTo(graph, run, end.to), to] } : null;
}
