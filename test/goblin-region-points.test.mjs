// SPDX-License-Identifier: AGPL-3.0-only
// In a region's cut, a feature that reaches in from outside keeps its huge shape for a query by
// points (the SQL page's), its point past the region's edge but in the box asked for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { cutRegion, folderFetch } from "../tools/goblin/region.mjs";
import { goblin } from "./goblin.helper.mjs";

test("region: a huge shape reaching in, its point outside: read, unless the box asked for hasn't its point", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-points-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // (A river's bank of 4,000 points, from -80.45 to -80.25: kept apart from its tile.)
    const top = Array.from({ length: 4000 }, (_, i) => [-80.45 + i * 0.00005, 43.42 + (i % 7) * 0.0001]);
    const ring = [...top, [-80.25, 43.4], [-80.45, 43.4], top[0]];
    const river = { t: "w", id: 7, tags: { natural: "water", name: "River" }, p: [-80.3, 43.41], b: [-80.45, 43.4, -80.25, 43.4206], g: { type: "Polygon", coordinates: [ring] } };
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify([river])));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 9, bbox: [-80.6, 43.2, -80.2, 43.6], features: 1 }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const build = await folderFetch(join(dir, "out"), "base");
    await cutRegion("base", [-80.6, 43.3, -80.4, 43.5], join(dir, "cut"), { fetch: build, places: null, boundaries: null });
    const whole = await openGoblin("base", { fetch: build }), cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    const shape = async (g, o) => (await g.query({ filter: (t) => t.natural === "water", points: true, ...o })).features[0].geometry;
    const wide = [-180, -90, 180, 90], big = await shape(whole, { bbox: wide });
    assert.equal(big.type, "Polygon");
    assert.ok(big.coordinates[0].length > 3000);
    assert.deepEqual(await shape(cut, { bbox: wide }), big);
    assert.deepEqual(await shape(cut, { bbox: wide, boxes: [[-80.6, 43.3, -80.2, 43.5]] }), big);
    // (Its point not in the box: not read, on the cut or the build.)
    for (const g of [whole, cut]) assert.notDeepEqual(await shape(g, { bbox: [-80.6, 43.3, -80.4, 43.5] }), big);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
