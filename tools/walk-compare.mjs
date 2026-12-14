// Walking distances from pins, worked out on the GOB's ways and on the
// basemap's Protomaps tiles (js/core/tileways.js), side by side: how far
// apart they are, what each can't reach, and what each costs to read.
// Issues #117, #180: whether routing can move from the GOB to the tiles.
//
//   [ZOOM=14|15] NODE_USE_ENV_PROXY=1 node tools/walk-compare.mjs [joins, e.g. 0,1,2,5]
//
// Protomaps' API answers only pages on our domains, so the tiles are asked
// for as from www.furfle.com.
//
// For each pin, the same 300 points around it (seeded), each walked to on
// both; differences are the tiles' distance less the GOB's.

import { walkways } from "../js/core/data.js";
import { tileWalkwaysIn, TILE_ZOOM } from "../js/core/tileways.js";
import { buildGraph, distancesFrom, walkTo } from "../js/core/routing.js";

const PINS = [
  { name: "Kitchener, City Hall", at: [-80.4925, 43.4516] },
  { name: "Waterloo, suburbs", at: [-80.5400, 43.4700] },
  { name: "Toronto, Christie Pits", at: [-79.4200, 43.6640] },
  { name: "Victoria, James Bay", at: [-123.3745, 48.4135] },
];
const WALK_MAX = 3000, POINTS = 300, SPREAD = 2500;
// "1": join ends within 1 m; "1x": and crossings too.
const zoom = +(process.env.ZOOM || TILE_ZOOM);
const asSite = (url, opts = {}) => fetch(url, { ...opts, headers: { ...opts.headers, origin: "https://www.furfle.com" } });
const joins = (process.argv[2] || "0,1,1x,2x").split(",").map((j) => ({ label: j, join: parseFloat(j) || 0, crossings: j.endsWith("x") }));

// The same points every run: a small seeded generator.
function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : NaN);
const m = (x) => (Number.isFinite(x) ? `${Math.round(x)} m` : "-");

for (const pin of PINS) {
  const [lng, lat] = pin.at;
  const dy = (WALK_MAX + 300) / 111195, dx = dy / Math.cos((lat * Math.PI) / 180);
  const bbox = [lng - dx, lat - dy, lng + dx, lat + dy];
  let t = performance.now();
  const gobWays = await walkways(bbox);
  const gobMs = performance.now() - t;
  t = performance.now();
  const ofm = await tileWalkwaysIn(bbox, { zoom, fetch: asSite });
  const ofmMs = performance.now() - t;
  const rand = seeded(117);
  const targets = Array.from({ length: POINTS }, () => {
    const r = SPREAD * Math.sqrt(rand()), a = 2 * Math.PI * rand();
    return { type: "Point", coordinates: [lng + (r * Math.cos(a)) / 111195 / Math.cos((lat * Math.PI) / 180), lat + (r * Math.sin(a)) / 111195] };
  });
  const gobGraph = buildGraph(gobWays);
  const gobRun = distancesFrom(gobGraph, pin.at, { max: WALK_MAX });
  const gob = targets.map((g) => walkTo(gobGraph, gobRun, g)?.metres ?? null);
  console.log(`\n${pin.name}: GOB ${gobWays.length} ways, ${(gobMs / 1000).toFixed(1)} s; z${zoom} tiles ${ofm.tiles} (${(ofm.bytes / 1e6).toFixed(1)} MB), ${ofm.features.length} lines, ${(ofmMs / 1000).toFixed(1)} s`);
  console.log(`  GOB reaches ${gob.filter((d) => d !== null).length} of ${POINTS} points`);
  for (const { label, join, crossings } of joins) {
    const graph = buildGraph(ofm.features, { join, crossings });
    const run = distancesFrom(graph, pin.at, { max: WALK_MAX });
    const got = targets.map((g) => (run ? walkTo(graph, run, g)?.metres ?? null : null));
    const both = [], rel = [];
    let onlyGob = 0, onlyOfm = 0;
    got.forEach((d, i) => {
      const g = gob[i];
      if (g === null && d === null) return;
      if (d === null) return onlyGob++;
      if (g === null) return onlyOfm++;
      both.push(d - g);
      rel.push(Math.abs(d - g) / Math.max(g, 1));
    });
    const abs = both.map(Math.abs);
    console.log(`  tiles, join ${label}: both ${both.length}, only GOB ${onlyGob}, only tiles ${onlyOfm}; |diff| median ${m(pct(abs, 0.5))}, p90 ${m(pct(abs, 0.9))}, max ${m(Math.max(...abs))}; within 5%: ${Math.round((100 * rel.filter((r) => r <= 0.05).length) / Math.max(1, rel.length))}%; tiles longer by >100 m: ${both.filter((d) => d > 100).length}, shorter by >100 m: ${both.filter((d) => d < -100).length}, by >20 m: ${both.filter((d) => d < -20).length}`);
  }
}
