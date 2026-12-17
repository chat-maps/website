// The name index's areas (#346): a goblin's world cut in two, again and again, until each
// part holds at most CAP features, each cut along the emptiest line through the middle of
// its part, so that cuts go through countryside and sea rather than through cities.
//
//   node tools/goblin/areas.mjs SIDECAR_DIR [OUT.json]   (CAP=features, default 40e6)
//
// Features are counted by tile (index.json's tiles[].features), each at its tile's middle;
// tiles below z10 (the few big features of a large square) are left out of the count.
// Areas are [west, south, east, north], west and south inside, east and north not: a
// point is in exactly one.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readIndex, writeIndex } from "./indexfile.mjs";

export const CAP = 40e6; // about Ontario's: built in memory in ~7 GB (tools/goblin/names.mjs)
const STEP = 0.05; // the lines tried, this far apart (degrees)
const NEAR = 0.1; // a line's features: those of tiles whose middle is this near it (degrees)
const MIN_ZOOM = 10;

const km = (dx, dy, lat) => Math.hypot(dx * 111.32 * Math.cos((lat * Math.PI) / 180), dy * 110.54);

/**
 * Areas for these tiles, each with its features: [{ box: [w, s, e, n], features }], in
 * the order the cuts leave them (west or south first).
 * @param {{bbox: number[], features: number, zoom: number}[]} tiles
 */
export function splitAreas(tiles, { cap = CAP } = {}) {
  const pts = tiles.filter((t) => t.zoom >= MIN_ZOOM && t.features > 0).map((t) => ({ x: (t.bbox[0] + t.bbox[2]) / 2, y: (t.bbox[1] + t.bbox[3]) / 2, f: t.features }));
  const out = [];
  const split = (box, list) => {
    const f = list.reduce((n, t) => n + t.f, 0);
    if (!f) return;
    // (One tile's worth is as fine as it gets: a single tile over the cap is an area.)
    if (f <= cap || new Set(list.map((t) => `${t.x},${t.y}`)).size < 2) return void out.push({ box, features: f });
    const [w, s, e, n] = box, lat = (s + n) / 2;
    // Across the longer side; across the other if its tiles are all in one line that way.
    let ax = km(e - w, 0, lat) >= km(0, n - s, lat) ? "x" : "y";
    if (new Set(list.map((t) => t[ax])).size < 2) ax = ax === "x" ? "y" : "x";
    // The lines through the middle half of its features; the one with least near it, the
    // nearer the middle the better among equals. (Counted as the sum of the squares of its
    // tiles' features: a line past ten villages is better than one through a city.) A cut
    // leaves tiles on both sides of it: past the first, at or before the last.
    const sorted = [...list].sort((a, b) => a[ax] - b[ax]);
    const first = sorted[0][ax], last = sorted[sorted.length - 1][ax];
    let acc = 0, lo = null, hi = null, mid = null;
    for (const t of sorted) {
      acc += t.f;
      if (lo === null && acc >= f * 0.25) lo = t[ax];
      if (mid === null && acc >= f * 0.5) mid = t[ax];
      if (hi === null && acc >= f * 0.75) hi = t[ax];
    }
    let cut = null, best = Infinity;
    for (let k = Math.ceil(lo / STEP); k * STEP <= hi; k++) {
      const c = +(k * STEP).toFixed(6);
      if (!(c > first && c <= last)) continue;
      let near = 0;
      for (const t of sorted) if (Math.abs(t[ax] - c) < NEAR) near += t.f * t.f;
      if (near < best || (near === best && Math.abs(c - mid) < Math.abs(cut - mid))) (best = near), (cut = c);
    }
    // (A middle half narrower than a step: cut at its middle tile, or just past the first.)
    if (cut === null) cut = mid > first ? mid : sorted.find((t) => t[ax] > first)[ax];
    const [a, b] = ax === "x" ? [[w, s, cut, n], [cut, s, e, n]] : [[w, s, e, cut], [w, cut, e, n]];
    split(a, list.filter((t) => t[ax] < cut));
    split(b, list.filter((t) => t[ax] >= cut));
  };
  split([-180, -90, 180, 90], pts);
  return out;
}

/** The area holding [lng, lat]: its index in `areas`, or -1. */
export function areaOf(areas, [x, y]) {
  return areas.findIndex(({ box: [w, s, e, n] }) => x >= w && y >= s && (x < e || e === 180) && (y < n || n === 90));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, outPath] = process.argv.slice(2);
  if (!dir) throw new Error("usage: node tools/goblin/areas.mjs SIDECAR_DIR [OUT.json]");
  const index = readIndex(dir);
  const cap = +(process.env.CAP || CAP);
  if (!(cap > 0)) throw new Error(`CAP=${process.env.CAP}: want a number of features`);
  const areas = splitAreas(index.tiles, { cap });
  const sizes = areas.map((a) => a.features).sort((a, b) => b - a);
  console.log(`${areas.length} areas of at most ${(cap / 1e6).toFixed(0)}M features (the biggest ${(sizes[0] / 1e6).toFixed(1)}M, the median ${(sizes[sizes.length >> 1] / 1e6).toFixed(1)}M)`);
  if (outPath) writeFileSync(outPath, JSON.stringify(areas.map(({ box, features }) => ({ box, features }))));
}
