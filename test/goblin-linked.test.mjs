// SPDX-License-Identifier: AGPL-3.0-only
// A query with linked (js/goblin/index.js, What's here's full answer, #779): of the routes
// and waterways, only those something kept in the box is part of, or a route of theirs is,
// with their shapes; the others neither kept nor their huge shapes and members read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";

// A road through the box, in a bus route (7), itself in a route master (20); a long route
// (8) of ways elsewhere, its box over the box; a railway (9) drawn whole, 4000 points
// (a huge shape), passing near it; and a café in the box. (Each with its parents' IDs, pa,
// as goblin-rs build gives them.)
const line = (x0, x1, y) => ({ type: "LineString", coordinates: [[x0, y], [x1, y]] });
const far = Array.from({ length: 6 }, (_, i) => ({ t: "w", id: 200 + i, tags: { highway: "primary" }, pa: [8], g: line(-81.9 + i * 0.3, -81.7 + i * 0.3, 44.5) }));
const rail = [];
for (let i = 0; i <= 4000; i++) rail.push([-81.9 + (i / 4000) * 2.8, 43.52 + 0.2 * Math.sin(i / 50)]);
const records = [
  { t: "w", id: 100, tags: { highway: "primary", name: "Main" }, pa: [7, 8], g: line(-80.6, -80.4, 43.5) },
  { t: "w", id: 101, tags: { highway: "primary", name: "Main" }, pa: [7], g: line(-80.4, -80.2, 43.5) },
  { t: "r", id: 7, tags: { type: "route", route: "bus", name: "7 Main" }, pa: [20], p: [-80.4, 43.5], b: [-80.6, 43.5, -80.2, 43.5], m: [["w", 100, ""], ["w", 101, ""]] },
  { t: "r", id: 20, tags: { type: "route_master", route_master: "bus", name: "7" }, p: [-80.4, 43.5], b: [-80.6, 43.5, -80.2, 43.5], m: [["r", 7, ""]] },
  ...far,
  { t: "r", id: 8, tags: { type: "route", route: "hiking", name: "Long Trail" }, p: [-80.5, 44.0], b: [-81.9, 43.5, -80.2, 44.5], m: [...far.map((w) => ["w", w.id, ""]), ["w", 100, ""]] },
  { t: "r", id: 9, tags: { type: "route", route: "train", name: "Express" }, p: [-80.5, 43.6], b: [-81.9, 43.3, -79.1, 43.72], g: { type: "LineString", coordinates: rail } },
  { t: "n", id: 1, tags: { amenity: "cafe", name: "Café" }, p: [-80.45, 43.49] },
];

test("goblin linked: only the routes something in the box is part of", async () => {
  const dir = mkdtempSync(join(tmpdir(), "linked-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = (t) => !!(t.highway || t.route || t.route_master || t.amenity);
    const query = async (bbox, linked) => (await openGoblin("base", { fetch })).query({ bbox, filter, linked });
    const huge = (q) => q.stats.reads.filter(([k]) => /\|b\d+$/.test(k)).length;
    const ids = (q) => q.features.map((f) => f.id).sort();
    // A box on the road by the café: the bus route and its master are near; the hiking
    // route has a way in it too (100), so it's kept; the railway passes 2 km off.
    const box = [-80.47, 43.48, -80.43, 43.51];
    const [all, some] = [await query(box, false), await query(box, true)];
    assert.ok(ids(all).includes("relation/9") && huge(all) > 0, "without linked: the railway, its huge shape read");
    assert.deepEqual(ids(some), ids(all).filter((id) => id !== "relation/9"));
    assert.equal(some.stats.unlinked, 1);
    assert.equal(huge(some), 0, "linked: the railway's huge shape not read");
    const geom = (q, id) => q.features.find((f) => f.id === id).geometry;
    assert.deepEqual(geom(some, "relation/7"), geom(all, "relation/7"), "a route kept: its shape as before");
    assert.ok(ids(some).includes("relation/20"), "and the route master of a route kept");
    // A box away from the bus route's road: neither it nor its master.
    const off = [-81.0, 43.0, -80.96, 43.03];
    const none = await query(off, true);
    assert.ok(!ids(none).some((id) => id.startsWith("relation/")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
