// Small boxes round points, for looking things up near them only: one box per
// cluster of points (those in the same CELL), not one box round all of them.
// A box round every lift in Utah is all of Utah (issue #277).

const CELL = 0.1; // degrees: about 11 km north to south
// At most this many boxes: what's read is checked against each (thousands of
// playgrounds: bigger cells, fewer boxes).
const MAX_BOXES = 64;

/**
 * Boxes that together cover `pad` metres round each of `points` ([lon, lat]).
 * @returns {number[][]} [west, south, east, north] boxes
 */
export function boxesAround(points, pad, { max = MAX_BOXES } = {}) {
  for (let cell = CELL; ; cell *= 2) {
    const boxes = clusters(points, pad, cell);
    if (boxes.length <= max || cell > 360) return boxes;
  }
}

function clusters(points, pad, cell) {
  const boxes = new Map();
  for (const p of points) {
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const [x, y] = p;
    const dy = pad / 110000, dx = pad / (110000 * Math.max(0.01, Math.cos((y * Math.PI) / 180)));
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    const b = boxes.get(key);
    if (b) {
      b[0] = Math.min(b[0], x - dx); b[1] = Math.min(b[1], y - dy);
      b[2] = Math.max(b[2], x + dx); b[3] = Math.max(b[3], y + dy);
    } else boxes.set(key, [x - dx, y - dy, x + dx, y + dy]);
  }
  return [...boxes.values()];
}
