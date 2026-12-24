// Small boxes round points, for looking things up near them only: one box per
// cluster of points (those in the same CELL), not one box round all of them.
// A box round every lift in Utah is all of Utah (issue #277).

const CELL = 0.1; // degrees: about 11 km north to south
// At most this many boxes (thousands of playgrounds: bigger cells, fewer boxes). Not
// fewer: a lookup reads what's in its boxes, and bigger ones read far more than they
// need (Utah's lifts' ends in 64 boxes: a tenth of the state, #383). The goblin sidecar
// checks what it reads against them by a grid (js/goblin/index.js meetsAny).
const MAX_BOXES = 4096;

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

/**
 * Boxes that together cover `boxes` (each area's own), merged where many are near
 * one another (their centres in the same cell), at most `max` of them.
 */
export function boxesOver(boxes, { max = MAX_BOXES } = {}) {
  for (let cell = CELL; ; cell *= 2) {
    const out = new Map();
    for (const b of boxes) {
      const key = `${Math.floor((b[0] + b[2]) / 2 / cell)},${Math.floor((b[1] + b[3]) / 2 / cell)}`;
      const o = out.get(key);
      if (o) { o[0] = Math.min(o[0], b[0]); o[1] = Math.min(o[1], b[1]); o[2] = Math.max(o[2], b[2]); o[3] = Math.max(o[3], b[3]); }
      else out.set(key, [...b]);
    }
    if (out.size <= max || cell > 360) return [...out.values()];
  }
}

/** The box round `boxes`. */
export const unionOf = (boxes) => [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
