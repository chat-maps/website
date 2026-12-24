// Dot density: counts by area drawn as dots, one per so many (people,
// households…), placed at random inside the area, or better inside its
// populated blocks (so none land in parks or water), each group of a total
// in its own colour (renters and owners, ways to get to work), the dots
// mixed so no group sits on top. Seeded by each area's id: the same area
// always gets the same dots. Plugins give the areas and counts
// (js/map/plugins/census/: dissemination areas and their blocks); a dot is an
// ordinary point feature after that.

import { seeded, seedOf, randomIn } from "./scatter.js";

// About how many dots a map's whole area gets: enough to read, few enough not to turn solid.
export const DOTS_TARGET = 8000;
// Zoomed in, more: each zoom in a level with fewer per dot (100, 50, 20, 10…),
// down to 1, at most LEVELS of them and MAX_DOTS dots in all.
export const LEVELS = 4;
export const MAX_DOTS = 100000;

/** So many per dot, a round number: about `total` / `target` (1, 2, 5, 10, 20, 50…). */
export function perDot(total, target = DOTS_TARGET) {
  const want = total / target;
  if (!(want > 1)) return 1;
  const p = 10 ** Math.floor(Math.log10(want));
  return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= want);
}

// The round number under one: 100 → 50 → 20 → 10 → 5…
const niceDown = (p) => { const e = 10 ** Math.floor(Math.log10(p)), m = Math.round(p / e); return m === 1 ? e / 2 : m === 2 ? e : 2 * e; };

const EARTH = 40075016.686;
/**
 * How many per dot at each level, zoomed out to in: the first fitted to show
 * the whole box at about DOTS_TARGET dots, then fewer per dot each zoom in;
 * and the zoom that shows the whole box (the first level's), whole.
 * @returns {{levels: number[], zoom: number}}
 */
export function dotLevels(total, bbox, target = DOTS_TARGET) {
  const levels = [perDot(total, target)];
  while (levels.length < LEVELS && levels.at(-1) > 1 && total / niceDown(levels.at(-1)) <= MAX_DOTS) levels.push(niceDown(levels.at(-1)));
  const [minX, minY, maxX, maxY] = bbox;
  const lat = (minY + maxY) / 2;
  const span = Math.max((maxX - minX) * 111320 * Math.cos((lat * Math.PI) / 180), (maxY - minY) * 110570, 1);
  const zoom = Math.round(Math.log2((EARTH * Math.cos((lat * Math.PI) / 180) * 800) / (512 * span)));
  return { levels, zoom };
}

/** The level shown at a zoom: one more each zoom in from the whole box's. */
export const levelAt = (zoom, fit, n) => Math.max(0, Math.min(n - 1, Math.floor(zoom - fit)));

/**
 * Whether a dot shows at a zoom: its level (`_lv`, from its draw: a dot at
 * the finest level is among the coarser levels' at the odds of their counts)
 * is shown there. Dots carry their layer's levels (`lvs`) and fit zoom (`zf`).
 */
export const dotShown = (p, zoom) => zoom == null || !p?.lvs || p._lv <= levelAt(zoom, p.zf, p.lvs.length);

/** How many per dot at a zoom, from a dots layer's features (null: no dots). */
export function perAt(fc, zoom) {
  const p = fc?.features?.find((f) => f.properties?.lvs)?.properties;
  if (!p) return null;
  return zoom == null ? p.lvs[0] : p.lvs[levelAt(zoom, p.zf, p.lvs.length)];
}

/**
 * Each dot's level, for `levels` (made at the last, the finest): the
 * coarsest at which it shows, by its draw `r` (0–1): at 10 a dot and 50 at
 * the coarsest, one in five shows there.
 */
export function levelOf(r, levels) {
  const finest = levels.at(-1);
  const i = levels.findIndex((per) => r < finest / per);
  return i < 0 ? levels.length - 1 : i;
}

/**
 * The dots for some areas' counts.
 * @param {{id: string, geometry: object, counts: Object<string, number>}[]} areas  each area's count per group
 * @param {Map<string, {geometry: object, weight: number}[]>} blocks  an area's populated blocks, by its id,
 *   each weighted by who lives there (people, households); an area without any gets dots anywhere in it
 * @param {number} per  so many per dot
 * @returns {{type: "Feature", geometry: object, properties: {group: string, area: string, r: number}}[]}  in mixed order;
 *   r: a draw (0–1) for its level (levelOf)
 */
export function makeDots(areas, blocks, per) {
  const out = [];
  for (const a of areas) {
    const rand = seeded(seedOf(a.id));
    const inside = (blocks.get(a.id) || []).filter((b) => b.weight > 0 && b.geometry);
    const total = inside.reduce((s, b) => s + b.weight, 0);
    // A block, in proportion to its weight.
    const pick = () => {
      let r = rand() * total;
      for (const b of inside) if ((r -= b.weight) < 0) return b;
      return inside.at(-1);
    };
    for (const [group, count] of Object.entries(a.counts)) {
      if (!(count > 0)) continue;
      // So many whole dots, and one more at the odds of what's left (3 renters at 5 a dot: a dot 3 times in 5).
      const exact = count / per;
      const n = Math.floor(exact) + (rand() < exact - Math.floor(exact) ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const at = randomIn(inside.length ? pick().geometry : a.geometry, rand);
        if (at) out.push({ type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { group, area: a.id, r: rand() } });
      }
    }
  }
  // Mixed (seeded), so the last group drawn doesn't cover the rest.
  const rand = seeded(out.length + 1);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
