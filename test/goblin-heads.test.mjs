import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";

// A small sidecar: four tiles side by side, each a cafe and a named footway.
function sidecar() {
  const dir = mkdtempSync(`${tmpdir()}/goblin-heads-`);
  mkdirSync(`${dir}/json/tiles`, { recursive: true });
  const tiles = [];
  for (let i = 0; i < 4; i++) {
    const x = -80.6 + i * 0.1;
    const records = [
      { t: "n", id: 10 + i, tags: { amenity: "cafe", name: `Cafe ${i}` }, p: [x + 0.01, 43.41] },
      { t: "w", id: 20 + i, tags: { highway: "footway", name: `Trail ${i}` }, b: [x + 0.02, 43.42, x + 0.03, 43.43], p: [x + 0.025, 43.425], g: { type: "LineString", coordinates: [[x + 0.02, 43.42], [x + 0.03, 43.43]] } },
    ];
    writeFileSync(`${dir}/json/tiles/${i + 1}.json.gz`, gzipSync(JSON.stringify(records)));
    tiles.push({ tip: i + 1, zoom: 12, bbox: [x, 43.4, x + 0.1, 43.5], bytes: 1, features: records.length });
  }
  writeFileSync(`${dir}/json/index.json`, JSON.stringify({ format: "goblin-1", source: { guid: "g" }, tiles }));
  execFileSync("node", ["tools/goblin/themed.mjs", `${dir}/json`, `${dir}/packed`], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
  execFileSync("node", ["tools/goblin/heads.mjs", `${dir}/packed`, `${dir}/packed`], { stdio: "ignore" });
  return `${dir}/packed`;
}

// Serves the directory, by range, counting what's asked for; `drop` leaves heads.pack out of the index.
const serve = (dir, asked, drop = false) => async (url, opts) => {
  const path = url.slice("base/".length).split("?")[0];
  if (path === "index.json") {
    const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
    if (drop) delete index.heads;
    return new Response(JSON.stringify(index));
  }
  asked.push(path);
  const [, a, b] = opts.headers.Range.match(/bytes=(\d+)-(\d+)/);
  return new Response(readFileSync(`${dir}/${path}`).subarray(+a, +b + 1), { status: 206 });
};

test("goblin heads.pack: a box's heads in one read, and the same answers as without it (#285)", async () => {
  const dir = sidecar();
  const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  assert.deepEqual(index.heads.parts, [{ file: "heads.0.pack", start: 0 }]);
  assert.equal(index.heads.bytes, readFileSync(`${dir}/heads.0.pack`).length);
  const bbox = [-80.7, 43.3, -80.1, 43.6];
  const answers = [];
  for (const drop of [true, false]) {
    const asked = [];
    const g = await openGoblin("base", { fetch: serve(dir, asked, drop) });
    const cafes = await g.query({ bbox, filter: (t) => t.amenity === "cafe" });
    const trails = await g.query({ bbox, filter: (t) => t.name === "Trail 2", names: ["Trail 2"], exact: true, ways: true });
    answers.push(JSON.stringify([cafes.features, trails.features]));
    const heads = asked.filter((p) => p.startsWith("heads."));
    if (drop) assert.equal(heads.length, 0);
    else assert.equal(heads.length, 1); // (four tiles' heads and way names: one block)
    assert.equal(cafes.features.length, 4);
    assert.deepEqual(trails.features.map((f) => f.id), ["way/22"]);
  }
  assert.equal(answers[0], answers[1]);
});

test("goblin heads.pack: prefetched heads are read once, and counted for the query that uses them", async () => {
  const dir = sidecar();
  const asked = [];
  const g = await openGoblin("base", { fetch: serve(dir, asked) });
  g.prefetch([-80.7, 43.3, -80.1, 43.6]);
  const fc = await g.query({ bbox: [-80.7, 43.3, -80.1, 43.6], filter: (t) => t.amenity === "cafe" });
  assert.equal(fc.features.length, 4);
  assert.equal(asked.filter((p) => p.startsWith("heads.")).length, 1);
  assert.equal(fc.stats.reads.filter((r) => r[0].endsWith("h")).length, 4);
});
