// The SQL page's junctions table's rows (tables.js), made where the map's data is read
// (reader.js poiRows: a way's "arms"), so its shape needn't be sent.
const R = 6371008.8, rad = Math.PI / 180;

// junctions' rows for a way (its "@junctions", [[index, node id], …], and its shape): one
// for each arm it has at each of its junctions: at an end, one; at a point along it, two, back (forward 0) and ahead
// (forward 1). A closed way has no ends: its first point is a point along it. bearing: the
// arm's direction, degrees clockwise from north, from the junction to its point 25 m or
// more along (or its end, if nearer): not to the next, where a divided road's two sides
// part, or a street bends at the corner. (Its lon and lat: its shape's point, as pois'.)
export function armsOf(junctions, g) {
  const c = g?.type === "LineString" ? g.coordinates : g?.type === "Polygon" ? g.coordinates[0] : null;
  if (!Array.isArray(junctions) || !c || c.length < 2) return [];
  const n = c.length, closed = c[0][0] === c[n - 1][0] && c[0][1] === c[n - 1][1];
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  // (The point along from k, going d, AIM metres or more away: else the furthest there is,
  // the way's end; past the end of a closed way, round, to k. Null: none that isn't k's.)
  const AIM = 25, m = (a, b) => Math.hypot((b[0] - a[0]) * Math.cos(a[1] * rad), b[1] - a[1]) * rad * R;
  const toward = (k, d) => {
    let best = null;
    for (let q = k + d, left = n; left-- > 0; q += d) {
      if (q < 0 || q >= n) { if (!closed) break; q = q < 0 ? n - 1 : 0; }
      if (q === k) break;
      if (same(c[q], c[k])) continue;
      best = q;
      if (m(c[k], c[q]) >= AIM) break;
    }
    return best;
  };
  const out = [], seen = new Set();
  for (const [index, id] of junctions) {
    const osm = `n${id}`;
    const k = closed && index === n - 1 ? 0 : index;
    if (!(k >= 0 && k < n) || seen.has(`${osm}\t${k}`)) continue;
    seen.add(`${osm}\t${k}`);
    const [x, y] = c[k], lon = Math.round(x * 1e5) / 1e5, lat = Math.round(y * 1e5) / 1e5;
    const end = !closed && (k === 0 || k === n - 1);
    for (const d of [-1, 1]) {
      const q = toward(k, d);
      if (q == null) continue;
      const dx = (c[q][0] - x) * Math.cos(y * rad), dy = c[q][1] - y;
      const bearing = Math.round(((Math.atan2(dx, dy) / rad + 360) % 360) * 10) / 10;
      out.push({ node: osm, lon, lat, is_end: +end, forward: +(d > 0), bearing });
    }
  }
  return out;
}
