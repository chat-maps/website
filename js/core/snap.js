// SPDX-License-Identifier: AGPL-3.0-only
// A goblin sidecar's line is simplified to ~5 m (tools/goblin-rs/src/lossy.rs), so its
// highlight can sit beside the line the basemap draws. The basemap's lines have no IDs
// to match by (its roads and paths are merged), but they're there: snapLine moves the
// line onto the basemap's of the same kind that runs along it, all the way.

/** The basemap's transportation class for a feature's tags (OpenMapTiles), or null for any. */
export function tileClass(p) {
  const h = (p.highway || "").replace(/_link$/, "");
  if (["footway", "path", "cycleway", "steps", "bridleway", "pedestrian", "corridor"].includes(h)) return "path";
  if (["residential", "unclassified", "living_street", "road"].includes(h)) return "minor";
  if (["motorway", "trunk", "primary", "secondary", "tertiary", "service", "track"].includes(h)) return h;
  if (p.railway) return "rail"; // (or "transit")
  return h ? null : undefined; // (undefined: not a road or path, nothing to snap to)
}

const M = 111320; // metres a degree of latitude

/**
 * `line` ([lon, lat] points) moved onto `candidates` (the basemap's lines, each [lon,
 * lat] points): each point every `step` metres along it, to the nearest candidate
 * within `within` metres. Points `inside(p)` says are off the tiles read stay as they
 * are. Null if a tenth of those on them have no candidate near: it doesn't run along one.
 */
export function snapLine(line, candidates, { within = 6, step = 1, inside = () => true, maxPoints = 2000 } = {}) {
  if (line.length < 2 || !candidates.length) return null;
  const k = Math.cos((line[0][1] * Math.PI) / 180) * M;
  const xy = ([lon, lat]) => [lon * k, lat * M];
  const ll = ([x, y]) => [x / k, y / M];
  const pts = line.map(xy);
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  step = Math.max(step, length / maxPoints);
  // The candidates' segments near the line's box.
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const box = [Math.min(...xs) - within, Math.min(...ys) - within, Math.max(...xs) + within, Math.max(...ys) + within];
  const segs = [];
  for (const c of candidates) {
    for (let i = 1; i < c.length; i++) {
      const a = xy(c[i - 1]), b = xy(c[i]);
      if (Math.max(a[0], b[0]) < box[0] || Math.min(a[0], b[0]) > box[2] || Math.max(a[1], b[1]) < box[1] || Math.min(a[1], b[1]) > box[3]) continue;
      segs.push([a, b]);
    }
  }
  if (!segs.length) return null;
  const nearest = (p) => {
    let best = null, bd = within;
    for (const [a, b] of segs) {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
      const q = [a[0] + t * dx, a[1] + t * dy];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d <= bd) { bd = d; best = q; }
    }
    return best;
  };
  const out = [];
  let on = 0, missed = 0;
  const add = (p) => {
    let q = p;
    if (inside(ll(p))) {
      on++;
      q = nearest(p);
      if (!q) { missed++; q = p; }
    }
    const last = out[out.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 0.05) out.push(q);
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(l / step));
    for (let j = 0; j < n; j++) add([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]);
  }
  add(pts[pts.length - 1]);
  if (!on || missed > on / 10 || out.length < 2) return null;
  return out.map(ll);
}
