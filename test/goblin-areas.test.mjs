// The named-areas copy (#383): tools/goblin/kinds.mjs COPY=areas beside a goblin-10
// sidecar, every theme's named areas in spatial order, read by js/goblin/index.js for a
// query that wants only named areas (`areas`: the within plugin's "what's it in?").
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
// Parks of a few sizes over a few degrees, named or not; named points and lines; a
// road that's a park and a named building (other themes: the copy has them too).
const records = [];
for (let i = 0; i < 600; i++) {
  const x = -81 + (i % 30) * 0.15, y = 43 + Math.floor(i / 30) * 0.15, d = [0.001, 0.02, 0.4][i % 3];
  records.push({ t: "w", id: i + 1, tags: { leisure: "park", ...(i % 4 ? { name: `Park ${i}` } : {}) }, g: square(x, y, d) });
  records.push({ t: "n", id: i + 1, tags: { amenity: "cafe", name: `Cafe ${i}` }, p: [x + 0.0005, y + 0.0005] });
}
records.push({ t: "w", id: 5001, tags: { highway: "residential", name: "Main Street" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49, 43.41]] } });
records.push({ t: "w", id: 5002, tags: { building: "school", amenity: "school", name: "King School" }, g: square(-80.5, 43.4, 0.002) });
records.push({ t: "w", id: 5003, tags: { highway: "pedestrian", leisure: "park", name: "Plaza Park" }, g: square(-80.3, 43.3, 0.01) });

test("goblin areas: the named areas the tiles have, from the copy alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "areas-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 47], features: records.length }] }));
    const root = new URL("..", import.meta.url).pathname;
    const out = join(dir, "out");
    execFileSync("node", [join(root, "tools/goblin/themed.mjs"), join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    execFileSync("node", [join(root, "tools/goblin/kinds.mjs"), join(dir, "src"), out], { env: { ...process.env, COPY: "areas", BLOCK_KB: "2", DIR_KB: "0.3", ROOT: "2", TOP: "2" }, stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    assert.deepEqual(index.areas, { index: "areas.json", version: 2 });
    assert.ok(!index.kinds, "not the by-kind copy");
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const namedAreas = (fc) => fc.features.filter((f) => f.properties.name && /Polygon/.test(f.geometry?.type)).map((f) => f.id).sort();
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const g = await openGoblin("base", { fetch });
    const tilesOnly = await openGoblin("base", { fetch, areas: false });
    const bbox = [-82, 42, -76, 47];
    const parks = (t) => t.leisure === "park" && !!t.name;
    const cases = [
      { bbox, filter: parks },
      { bbox, filter: (t) => !!t.name },
      { bbox: [-80.55, 43.35, -80.25, 43.45], filter: (t) => !!t.name },
      { bbox, boxes: [[-80.9, 43.1, -80.8, 43.2], [-77.2, 45.5, -77.0, 45.7]], filter: parks },
    ];
    for (const q of cases) {
      const a = await tilesOnly.query(q), b = await g.query({ ...q, areas: true });
      assert.ok(b.stats.areas && !a.stats.areas);
      assert.equal(b.stats.tiles, 0, "no tiles read");
      assert.deepEqual(ids(b), namedAreas(a), JSON.stringify(q.bbox));
      assert.ok(ids(b).length > 0);
    }
    const all = ids(await g.query({ bbox, filter: (t) => !!t.name, areas: true }));
    assert.ok(all.includes("way/5002") && all.includes("way/5003"), "a building, a road: every theme's");
    assert.ok(!all.includes("way/5001") && !all.some((id) => id.startsWith("node/")), "not lines or points");
    // Without the copy (or turned off), the tiles, as ever.
    const off = await tilesOnly.query({ bbox, filter: parks, areas: true });
    assert.ok(!off.stats.areas && off.stats.tiles > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
