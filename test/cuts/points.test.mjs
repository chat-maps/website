// SPDX-License-Identifier: AGPL-3.0-only
// In a region's cut, a feature that reaches in from outside keeps its huge shape, its point
// past the region's edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openGoblin } from "../../js/goblin/index.js";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { folderFetch } from "../goblin.helper.mjs";
import { built, cutter } from "./cut.helper.mjs";

test("region: a huge shape reaching in, its point outside: read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "region-points-"));
  let c;
  try {
    // (A river's bank of 4,000 points, from -80.45 to -80.25: kept apart from its tile.)
    const top = Array.from({ length: 4000 }, (_, i) => [-80.45 + i * 0.00005, 43.42 + (i % 7) * 0.0001]);
    const ring = [...top, [-80.25, 43.4], [-80.45, 43.4], top[0]];
    const river = { t: "w", id: 7, tags: { natural: "water", name: "River" }, p: [-80.3, 43.41], b: [-80.45, 43.4, -80.25, 43.4206], g: { type: "Polygon", coordinates: [ring] } };
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records: [river] }]), build = await folderFetch(out, "base");
    c = await cutter(out);
    await c.cut([-80.6, 43.3, -80.4, 43.5], join(dir, "cut"), "--no-names");
    const whole = await openGoblin("base", { fetch: build }), cut = await openGoblin("base", { fetch: await folderFetch(join(dir, "cut"), "base") });
    const shape = async (g, o) => (await g.query({ filter: (t) => t.natural === "water", ...o })).features[0].geometry;
    const wide = [-180, -90, 180, 90], big = await shape(whole, { bbox: wide });
    assert.equal(big.type, "Polygon");
    assert.ok(big.coordinates[0].length > 3000);
    assert.deepEqual(await shape(cut, { bbox: wide }), big);
    assert.deepEqual(await shape(cut, { bbox: wide, boxes: [[-80.6, 43.3, -80.2, 43.5]] }), big);
  } finally { c?.close(); rmSync(dir, { recursive: true, force: true }); }
});
