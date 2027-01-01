// SPDX-License-Identifier: AGPL-3.0-only
// The map's reader with the latest edits (js/goblin/latest.js, #640): a build and two layers over
// it answer as a build of everything as it is now would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { openLatest, hidden } from "../js/goblin/latest.js";
import { latestUrl } from "../js/shared/latest.js";
import { hintsOf } from "../js/goblin/themes.js";
import { filterFor } from "../js/shared/filters.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { goblinRs, served } from "./goblin.helper.mjs";

const key = (id) => (BigInt("nwr".indexOf(id[0])) << 60n) | BigInt(id.slice(1));
/** hide.bin of these, as goblin-rs layer writes it. */
function hideBin(ids) {
  const out = [];
  let last = 0n;
  for (const k of ids.map(key).sort((a, b) => (a < b ? -1 : 1))) { let g = k - last; last = k; for (; g > 127n; g >>= 7n) out.push(Number(g & 127n) | 128); out.push(Number(g)); }
  return zstdCompressSync(Buffer.from(out));
}

test("what a layer replaces: each type's ids, past 2^53 apart", async () => {
  const ids = ["n0", "n7", "n13000000001", "w5", "w1400000000", "r1", "r19000000"];
  const has = await hidden(hideBin(ids));
  const type = { n: "node", w: "way", r: "relation" };
  for (const id of ids) assert.ok(has(type[id[0]], +id.slice(1)), id);
  for (const id of ["n1", "n5", "w0", "w7", "r0", "r5", "r19000001"]) assert.ok(!has(type[id[0]], +id.slice(1)), id);
  assert.ok(!(await hidden(hideBin([])))("node", 0));
});

test("only when the address asks", () => {
  const at = (href) => latestUrl(new URL(href));
  assert.equal(at("https://www.furfle.com/sql"), null);
  assert.equal(at("https://www.furfle.com/sql?latest=0"), null);
  assert.equal(at("https://www.furfle.com/map?latest"), "https://patches.furfle.com");
  // (Elsewhere only on a local server.)
  assert.equal(at("https://www.furfle.com/map?latest=https://example.com/x"), "https://patches.furfle.com");
  assert.equal(at("http://localhost:8000/map?latest=/goblins/latest/"), "http://localhost:8000/goblins/latest");
});

test("a build and the layers over it, as a build of all that", async () => {
  const boxes = [0, 1].map((k) => ({ tip: k + 1, zoom: 8, bbox: boxOf(8, 70 + k, 93) }));
  const at = (k, x, y) => { const [w, s, e, n] = boxes[k].bbox; return [w + x * (e - w), s + y * (n - s)]; };
  const cafe = (id, k, x, y, more = {}) => [k, { t: "n", id, tags: { amenity: "cafe", ...more }, p: at(k, x, y) }];
  const lake = (id, k, x, y, d) => { const [a, b] = at(k, x, y); return [k, { t: "w", id, tags: { natural: "water" }, g: { type: "Polygon", coordinates: [[[a, b], [a + d, b], [a + d, b + d], [a, b + d], [a, b]]] } }]; };
  const was = [...Array.from({ length: 40 }, (_, i) => cafe(i + 1, i % 2, 0.1 + i / 60, 0.3)), lake(1, 0, 0.2, 0.6, 0.02), lake(2, 1, 0.2, 0.6, 0.02)];
  // The first layer: 1 is gone, 2 renamed, 3 in the other tile, a new one, a lake's new shape.
  const day = [cafe(2, 1, 0.12, 0.3, { name: "Two" }), cafe(3, 1, 0.5, 0.5), cafe(100, 0, 0.5, 0.5), lake(1, 0, 0.2, 0.6, 0.05)];
  // The second: 2 again, the new one gone, 4 no longer a café.
  const late = [cafe(2, 1, 0.13, 0.31, { name: "Deux" }), [1, { t: "n", id: 4, tags: { amenity: "pub" }, p: at(1, 0.15, 0.3) }]];
  const id = ([, r]) => r.t + r.id, hideDay = ["n1", "n2", "n3", "w1"], hideLate = ["n2", "n4", "n100"];
  const over = (base, hide, layer) => [...base.filter((x) => !hide.includes(id(x))), ...layer];
  const now = over(over(was, hideDay, day), hideLate, late);
  const builds = await Promise.all([was, now, day, late].map((of) => served(boxes.map((b, k) => ({ ...b, records: of.filter((x) => x[0] === k).map((x) => x[1]) })).filter((t) => t.records.length))));
  const pub = mkdtempSync(join(tmpdir(), "latest-"));
  try {
    writeFileSync(join(builds[2].dir, "hide.bin"), hideBin(hideDay));
    writeFileSync(join(builds[3].dir, "hide.bin"), hideBin(hideLate));
    const none = mkdtempSync(join(pub, "none-"));
    writeFileSync(join(none, "hide.bin"), hideBin(["n5"]));
    const layers = [["day", builds[2].dir, true], ["new", builds[3].dir, true], ["last", none, false]].map(([name, dir, has]) => ({ name, has, old: [], first: Number(execFileSync(goblinRs(), ["layer", "file", dir, join(pub, `${name}.layer`)], { encoding: "utf8" })) }));
    writeFileSync(join(pub, "latest.json"), JSON.stringify({ build: "planet-1", names: "planet-names-1", to: "2026-12-31T19:00:00Z", layers }));
    const { serving } = await import("./goblin.helper.mjs"), server = await serving(pub);
    try {
      const latest = await openLatest(server.url, { at: () => builds[0].url }), full = await openGoblin(builds[1].url), old = await openGoblin(builds[0].url);
      assert.equal(latest.info.latest, "2026-12-31T19:00:00Z");
      const all = [0, 1, 2, 3].map((i) => Math[i < 2 ? "min" : "max"](...boxes.map((b) => b.bbox[i])));
      const said = async (g, tags, bbox = all) => {
        const filter = ["layer", { tags }, []];
        const fc = await g.query({ bbox, filter: filterFor(filter), ...hintsOf(filter) });
        return fc.features.map(({ properties: { "@bbox": b, ...p }, geometry }) => JSON.stringify([p, geometry])).sort();
      };
      for (const tags of [{ amenity: "cafe" }, { amenity: "pub" }, { amenity: "*" }, { natural: "water" }]) for (const bbox of [all, boxes[1].bbox]) {
        // (n5: the last layer's, which only hides.)
        const want = (await said(full, tags, bbox)).filter((f) => JSON.parse(f)[0]["@id"] !== 5 || tags.natural);
        assert.deepEqual(await said(latest, tags, bbox), want, JSON.stringify(tags));
        if (bbox === all) assert.notDeepEqual(await said(old, tags, bbox), want);
      }
      const filter = ["layer", { tags: { amenity: "cafe" } }, []], plan = await latest.query({ bbox: all, filter: filterFor(filter), ...hintsOf(filter), plan: true });
      assert.ok(plan.bytes > 0 && Array.isArray(plan.stats.reads));
      assert.deepEqual(await latest.shapesFor([]), { stats: { reads: [] } });
      // (A layer no longer there: an error which the page knows it by.)
      rmSync(join(pub, "day.layer"));
      await assert.rejects(openLatest(server.url, { at: () => builds[0].url }), /day\.layer: HTTP 404/);
    } finally { server.close(); }
  } finally { builds.forEach((b) => b.close()); rmSync(pub, { recursive: true }); }
});
