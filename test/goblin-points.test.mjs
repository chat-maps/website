// SPDX-License-Identifier: AGPL-3.0-only
// A query by points (js/goblin/index.js query's points, the SQL page's pois without
// intersects, #779): a feature whose point is outside the box has no huge shape read for
// it; one whose point is in it, as before. (A relation the build made no shape of, this
// route: its point either way, #1090.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";

// A lake of 4000 points (a huge shape) whose point is its middle, a bus route of ten ways
// whose point is at its east end, and a café by the lake's east shore.
const ring = [];
for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([-80.5 + 0.2 * Math.cos(a), 43.5 + 0.1 * Math.sin(a)]); }
ring.push(ring[0]);
const ways = Array.from({ length: 10 }, (_, i) => ({ t: "w", id: 100 + i, tags: { highway: "primary" }, g: { type: "LineString", coordinates: [[-80.9 + i * 0.08, 43.4], [-80.82 + i * 0.08, 43.4]] } }));
const records = [
  { t: "w", id: 9, tags: { natural: "water", name: "Lake" }, p: [-80.5, 43.5], b: [-80.7, 43.4, -80.3, 43.6], g: { type: "Polygon", coordinates: [ring] } },
  { t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Route" }, p: [-80.1, 43.4], b: [-80.9, 43.4, -80.1, 43.4], m: ways.map((w) => ["w", w.id, ""]) },
  ...ways,
  { t: "n", id: 1, tags: { amenity: "cafe" }, p: [-80.3, 43.45] },
];

test("goblin points: no huge shape nor members read for a feature whose point is outside the box", async () => {
  const dir = mkdtempSync(join(tmpdir(), "points-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = (t) => !!(t.natural || t.route || t.amenity);
    const query = async (bbox, points) => (await openGoblin("base", { fetch })).query({ bbox, filter, shapes: true, points });
    const huge = (q) => q.stats.reads.filter(([k]) => /\|b\d+$/.test(k)).length;
    const byId = (q) => Object.fromEntries(q.features.map((f) => [f.id, f.geometry.type]));
    // A box by the café, on the lake's shore and the route: neither's point in it.
    const shore = [-80.36, 43.38, -80.28, 43.52];
    const [all, some] = [await query(shore, false), await query(shore, true)];
    assert.ok(huge(all) > 0, "without points: the lake's shape read");
    assert.equal(huge(some), 0, "by points: the lake's shape not read");
    assert.equal(some.stats.away, 1, "the lake's (the route has no shape to read)");
    assert.deepEqual(byId(some), { "way/9": "Point", "relation/7": "Point", "node/1": "Point" });
    assert.deepEqual(some.features.map((f) => f.id).sort(), all.features.map((f) => f.id).sort());
    // A box round their points: both, as before.
    const middle = [-80.52, 43.38, -80.08, 43.52];
    const [a, b] = [await query(middle, false), await query(middle, true)];
    assert.ok(huge(b) > 0 && !b.stats.away);
    assert.deepEqual(byId(b), byId(a));
    assert.equal(byId(b)["way/9"], "Polygon");
    assert.equal(byId(b)["relation/7"], "Point", "no lines put together from its members (#1090)");
    const [x, y] = b.features.find((f) => f.id === "relation/7").geometry.coordinates;
    assert.ok(Math.abs(x + 80.1) < 1e-5 && Math.abs(y - 43.4) < 1e-5, "the build's point, on its grid");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
