// Base lifts and mid-mountain ones. A base lift is one you can start your
// day on: its bottom station has a car park, a bus stop or a station by it.
// The rest you reach on skis or by other lifts. (At Châtel every lift was
// within 175 m of a car park, or more than 500 m from one.)

/** How near (m) the bottom station has to be to a way of arriving. */
export const ARRIVAL_RADIUS = 200;

/** Ways of arriving without skis: car parks anyone may use, bus stops, stations. */
export function isArrival(t) {
  if (t.amenity === "parking") return !["private", "no"].includes(t.access);
  return t.highway === "bus_stop" || (t.public_transport === "platform" && t.bus === "yes") || ["station", "halt"].includes(t.railway);
}

const ends = (g) => {
  const lines = g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : null;
  return lines ? [lines[0][0], lines.at(-1).at(-1)] : null;
};

// Metres, roughly (fine within a few km), on a plane around `o`.
const planar = (o) => {
  const kx = 111320 * Math.cos((o[1] * Math.PI) / 180), ky = 110540;
  return (p) => [(p[0] - o[0]) * kx, (p[1] - o[1]) * ky];
};
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function inRing(p, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (r[i][1] > p[1] !== r[j][1] > p[1] && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}
/** Metres from `p` to a feature: a point, or a car park's outline (0 inside it). */
export function distanceTo(p, f) {
  const g = f.geometry;
  const xy = planar(p);
  const o = [0, 0];
  if (g.type === "Point") return Math.hypot(...xy(g.coordinates));
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : g.type === "LineString" ? [[g.coordinates]] : g.type === "MultiLineString" ? [g.coordinates] : [];
  let d = Infinity;
  for (const rings of polys) {
    const rs = rings.map((r) => r.map(xy));
    if (g.type.endsWith("Polygon") && inRing(o, rs[0])) return 0;
    for (const r of rs) for (let i = 1; i < r.length; i++) d = Math.min(d, segDist(o, r[i - 1], r[i]));
    if (rs[0].length === 1) d = Math.min(d, Math.hypot(...rs[0][0]));
  }
  return d;
}

/**
 * Marks which ends of each lift have a way of arriving near them:
 * _arriveStart, _arriveEnd (its line's first and last points). Which end is
 * the bottom is for chooseBase, from heights.
 */
export function markArrivals(lifts, arrivals, radius = ARRIVAL_RADIUS) {
  for (const f of lifts) {
    const e = ends(f.geometry);
    if (!e) continue;
    const near = (p) => arrivals.some((a) => distanceTo(p, a) <= radius);
    f.properties._arriveStart = near(e[0]);
    f.properties._arriveEnd = near(e[1]);
  }
  return lifts;
}

/**
 * Whether a lift is a base lift: a way of arriving by its bottom station.
 * The bottom is the lower end, from heights where known (NaN: not known),
 * else the line's first point: OpenStreetMap draws lifts uphill.
 */
export function isBase(props, startHeight = NaN, endHeight = NaN) {
  if (props._arriveStart === undefined) return undefined;
  const endIsBottom = Number.isFinite(startHeight) && Number.isFinite(endHeight) && endHeight < startHeight;
  return endIsBottom ? props._arriveEnd : props._arriveStart;
}

/** A lift line's two ends, [first, last], to look up their heights. */
export const liftEnds = ends;
