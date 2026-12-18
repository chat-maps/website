// A huge area's outline simplified (Douglas-Peucker) to fit beside its record, and how
// far it may be from the outline (#383): a point farther than that from its edge is in
// the area or not as by the outline itself (js/goblin/edge.js), so "what's it in?" needn't
// read the outline. The error is measured, not assumed: for each piece of the simplified
// edge, the farthest point of the outline it stands for (the outline between stays in a
// band that wide round the piece, so each is within it of the other, both ways).
import { segmentMetres, ringsOf } from "../../js/goblin/edge.js";
import { isBig } from "./big.mjs";

// A ring simplified to `tol` metres: [ring, its error in metres].
function ring(r, tol) {
  const n = r.length, k = Math.cos((r[0][1] * Math.PI) / 180);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let far = -1, most = 0;
    for (let x = i + 1; x < j; x++) { const d = segmentMetres(r[x], r[i], r[j], k); if (d > most) { most = d; far = x; } }
    if (far >= 0 && (most > tol || (i === 0 && j === n - 1))) { keep[far] = 1; stack.push([i, far], [far, j]); }
  }
  // (A ring needs four points: one that's less, its points a third of the way round each.)
  let at = [];
  for (let i = 0; i < n; i++) if (keep[i]) at.push(i);
  if (at.length < 4) at = [...new Set([0, Math.floor(n / 3), Math.floor((2 * n) / 3), n - 1])];
  let err = 0;
  for (let a = 1; a < at.length; a++) for (let x = at[a - 1] + 1; x < at[a]; x++) err = Math.max(err, segmentMetres(r[x], r[at[a - 1]], r[at[a]], k));
  return [at.map((i) => r[i]), err];
}

/** g (a Polygon or MultiPolygon) simplified till it isn't huge: { g, tol } (tol: its
 *  error, whole metres, rounded up), from `start` metres, doubling; or null. */
export function simplified(g, { start = 10 } = {}) {
  if (g?.type !== "Polygon" && g?.type !== "MultiPolygon") return null;
  for (let tol = start; tol < 1e6; tol *= 2) {
    let err = 0;
    // (Its points on the codec's grid, 1e-5 degrees, as a block keeps them: a metre more
    // of error at most; and none twice in a row.)
    const grid = (r) => { const out = []; for (const [x, y] of r) { const p = [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]; const l = out.at(-1); if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p); } return out; };
    // (A ring of less than four points on the grid, a few metres across: its points as
    // they were, on the grid; if fewer still, left out, a polygon too if it's its outer
    // ring, and its size in the error.)
    const one = (rs) => {
      const out = [];
      for (const r of rs) {
        const [s, e] = ring(r, tol);
        let q = grid(s);
        if (q.length < 4) q = grid(r);
        if (q.length < 4) { err = Math.max(err, tol, 10); if (!out.length) return null; continue; }
        err = Math.max(err, e + 1);
        out.push(q);
      }
      return out;
    };
    const out = g.type === "Polygon" ? { type: "Polygon", coordinates: one(g.coordinates) } : { type: "MultiPolygon", coordinates: g.coordinates.map(one).filter(Boolean) };
    if (!out.coordinates?.length) return null;
    if (!isBig(out)) return { g: out, tol: Math.ceil(err) };
  }
  return null;
}
export { ringsOf };
