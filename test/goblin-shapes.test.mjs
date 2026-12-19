// Huge shapes (goblin-rs themed: a feature's shape too big to keep in its theme, kept
// apart after the tile's themes): neighbours read in one request (#537).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";

test("goblin: a tile's huge shapes are read together, not one request each", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shapes-"));
  try {
    // Ten railways of 3000 points each (wiggling, so simplifying keeps them huge).
    const [w, s, e, n] = boxOf(6, 17, 23);
    const rs = [];
    for (let k = 0; k < 10; k++) {
      const y = s + (k + 0.5) * (n - s) / 10;
      const line = Array.from({ length: 3000 }, (_, i) => [w + (i + 0.5) * (e - w) / 3000, y + (i % 2) * 0.01]);
      rs.push({ t: "w", id: k + 1, tags: { railway: "rail", name: `Line ${k + 1}` }, p: line[1500], g: { type: "LineString", coordinates: line } });
    }
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [w, s, e, n], features: rs.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    assert.ok(JSON.parse(readFileSync(join(out, "index.json"))).tiles[0].big > 0, "the railways' shapes are huge");
    let asked = 0;
    const fetch = async (url, opts) => {
      const file = url.slice("base".length).split("?")[0], all = readFileSync(join(out, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      if (m && file !== "/index.json") asked++;
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch });
    const fc = await g.query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail" });
    assert.equal(fc.features.length, 10);
    for (const f of fc.features) assert.ok(f.geometry.coordinates.length > 1000, `${f.id}: its shape`);
    // Its head, its themes, its shapes: not a request a shape.
    assert.ok(asked <= 3, `${asked} requests`);
    // Not wanted (shapes: false): not read, each its point.
    asked = 0;
    const none = await (await openGoblin("base", { fetch })).query({ bbox: [w, s, e, n], filter: (t) => t.railway === "rail", shapes: false });
    assert.deepEqual(none.features.map((f) => f.id).sort(), fc.features.map((f) => f.id).sort());
    for (const f of none.features) assert.equal(f.geometry.type, "Point", f.id);
    assert.ok(asked <= 2, `${asked} requests`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
