// Which way a line goes, where OSM says: lifts are drawn bottom to top, ski
// runs downhill, waterways as they flow, and one-way roads the way traffic
// goes (oneway=-1: against the way's direction). For direction arrows.

const ONEWAY = new Set(["yes", "true", "1"]);

/** 1: the way's own direction; -1: against it; 0: no direction. */
export function direction(props) {
  if (!props) return 0;
  if (props.aerialway || props["piste:type"] || props.waterway) return 1;
  if (ONEWAY.has(props.oneway)) return 1;
  if (props.oneway === "-1" || props.oneway === "reverse") return -1;
  return 0;
}

/** Layers of things that go one way (lifts, runs, waterways) start with arrows. */
export const directedLayer = (tags) => Boolean(tags && (tags.aerialway || tags["piste:type"] || tags.waterway || tags.oneway));

/** Marks the features that go one way with _dir (1 or -1), for drawing arrows. */
export function markDirections(fc) {
  for (const f of fc?.features || []) {
    const d = direction(f.properties);
    if (d) f.properties._dir = d;
    else if (f.properties) delete f.properties._dir;
  }
  return fc;
}

/**
 * Points along a projected line (screen coordinates) to draw arrows at, one
 * every `spacing` px from half a spacing in: { x, y, angle } in degrees, the
 * way the line goes (turned round for dir -1).
 */
export function arrowsAlong(points, spacing, dir = 1) {
  const out = [];
  let next = spacing / 2;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const len = Math.hypot(x1 - x0, y1 - y0);
    while (len > 0 && next <= walked + len) {
      const t = (next - walked) / len;
      const angle = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI + (dir < 0 ? 180 : 0);
      out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, angle });
      next += spacing;
    }
    walked += len;
  }
  return out;
}
