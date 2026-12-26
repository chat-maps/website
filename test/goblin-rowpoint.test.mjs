// A row's point (the SQL page's lon and lat) is the same with its shape asked for or not,
// whatever the box: a relation the build made no shape of is its own point (#1090; its shape
// was once made of its members in the tiles read, so its label point moved with the box).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { matchRules } from "../js/shared/rules.js";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { poiRows } = await import("../js/sql/reader.js");

// A long bus route of ten ways, east to west: its own point (the build's) not its shape's middle.
const ways = Array.from({ length: 10 }, (_, i) => ({ t: "w", id: 100 + i, tags: { highway: "primary" }, g: { type: "LineString", coordinates: [[-80.9 + i * 0.08, 43.5], [-80.82 + i * 0.08, 43.5]] } }));
const route = { t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Route" }, p: [-80.3, 43.5], b: [-80.9, 43.5, -80.1, 43.5], m: ways.map((w) => ["w", w.id, ""]) };

test("a row's point: the same with its shape or without, whatever box", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rowpoint-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify([...ways, route])));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: 11 }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(dir, "out", url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const rules = [{ route: "bus" }];
    const point = async (bbox, shapes) => {
      const fc = await (await openGoblin("base", { fetch })).query({ bbox, filter: matchRules(rules), shapes });
      const f = fc.features.find((x) => x.id === "relation/7");
      const [row] = poiRows([f], { rules, fields: ["x", "y"] });
      return { at: [row.x, row.y], type: f.geometry?.type };
    };
    for (const bbox of [[-81, 43, -76, 46], [-80.95, 43.4, -80.85, 43.6]]) {
      const without = await point(bbox, false), withShape = await point(bbox, true);
      assert.equal(withShape.type, "Point", "no shape from its members (#1090)");
      assert.deepEqual(withShape.at, without.at, `${bbox}`);
      assert.deepEqual(without.at, [-803000003, 435000014], "its own point, on the grid (#805)");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
