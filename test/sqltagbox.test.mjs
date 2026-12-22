// SPDX-License-Identifier: AGPL-3.0-only
// has_tag() without a kind, in a box (#789: js/sql/reader.js pois): the box's tiles when
// they fit the budget, which have every feature with the tag (a building's too), not the
// tag index's, which has only the by-kind copy's; if they don't, the index only for a key
// it has every feature of (#789), else refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";
const { TABLES } = await import("../js/sql/tables.js");
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { forTests } = await import("../js/sql/reader.js");

// Toilets over the box, some with menstrual products, and a building with them too
// (not in the copy, so not in the index).
const records = [];
// (And many buildings without: the box's tiles then dearer than the index's few blocks.)
let seed = 5;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
// (Many: the kind's blocks dearer than the index's few with the tag, in a corner, as a
// tag's often are: one town's network.)
for (let i = 0; i < 6000; i++) records.push({ t: "n", id: i + 1, tags: { amenity: "toilets", name: `T${Math.floor(rnd() * 1e6)}`, operator: i % 200 === 1 ? "Ville" : `Op ${i % 40}`, ...(i % 200 === 1 ? { "toilets:menstrual_products": "yes" } : {}) }, p: i % 200 === 1 ? [-80.6 + rnd() * 0.01, 43.3 + rnd() * 0.01] : [-80.6 + rnd() * 0.3, 43.3 + rnd() * 0.3] });
for (let i = 0; i < 20000; i++) { const x = -80.6 + rnd() * 0.3, y = 43.3 + rnd() * 0.3; records.push({ t: "w", id: 10000 + i, tags: { building: "yes", "building:levels": String(1 + Math.floor(rnd() * 9)) }, p: [x, y], b: [x, y, x + 0.0001, y + 0.0001], g: { type: "Polygon", coordinates: [[[x, y], [x + 0.0001, y], [x + 0.0001, y + 0.0001], [x, y]]] } }); }
records.push({ t: "w", id: 5002, tags: { building: "yes", "toilets:menstrual_products": "yes" }, p: [-80.49995, 43.40005], b: [-80.5, 43.4, -80.4999, 43.4001], g: { type: "Polygon", coordinates: [[[-80.5, 43.4], [-80.4999, 43.4], [-80.4999, 43.4001], [-80.5, 43.4]]] } });

test("has_tag in a box: the box's tiles, every feature with the tag; the index only over budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tagbox-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    // (No widening, #789: the building left out of the copy, so its tiles alone have it.)
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "2", WIDEN_MAX: "0" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const tag = "toilets:menstrual_products";
    const q = { rules: [{ [tag]: "yes" }], anyKind: true, tagged: [tag, "yes"], bbox: [-80.6, 43.3, -80.3, 43.6], fields: ["osm"] };
    const osm = async (budget) => {
      forTests.use(await openGoblin("base", { fetch }), budget);
      const { chunks: [c] } = await forTests.pois(q);
      const t = new TextDecoder().decode(c.cols.osm.bytes);
      return c.n ? t.split("\u0001").sort() : [];
    };
    const all = await osm(Infinity);
    // (The tiles alone, copy: false: the by-kind copy's directory not read to plan them,
    // nor its blocks, #806. With it, a box of as many tiles as the copy's threshold: read.)
    const urls = [];
    const logged = (url, o) => { urls.push(url); return fetch(url, o); };
    for (const copy of [false, true]) {
      urls.length = 0;
      const g = await openGoblin("base", { fetch: logged, kinds: 1 });
      const p = await g.query({ bbox: q.bbox, filter: (t) => t[tag] === "yes", points: true, shapes: false, plan: true, copy });
      const fc = await g.query({ bbox: q.bbox, filter: (t) => t[tag] === "yes", points: true, shapes: false, copy });
      assert.ok(p.bytes > 0 && fc.features.length > 0);
      assert.equal(urls.some((u) => /\/kinds\.(\d+\.)?pack/.test(u)), copy, `copy ${copy}: ${urls}`);
    }
    assert.ok(all.includes("w5002"), `the building, from the tiles: ${all}`);
    // (A budget the tiles don't fit.)
    const g = await openGoblin("base", { fetch });
    const tiles = (await g.query({ bbox: q.bbox, filter: (t) => t[tag] === "yes", points: true, shapes: false, plan: true })).bytes;
    assert.ok(tiles > 50000, `the tiles: ${tiles} bytes`);
    // (The index hasn't the building's: refused, the tiles' cost said, not part of the
    // answer, #789.)
    await assert.rejects(osm(tiles - 1), /over budget: has_tag\(tags, 'toilets:menstrual_products'\) in this box needs at least .*its tiles/);
    // A kind and another key's tag, of a common key (#789: network= of bus routes): the
    // plan names the tag; read by the index, the same rows.
    const plan = TABLES.pois.plan({ kind: [{ op: "eq", v: "amenity=toilets" }], tags: [{ op: "has_tag", v: "operator=Ville" }] }, q.bbox, null, ["osm"]);
    assert.deepEqual(plan.alt, ["operator", "Ville", "amenity", "toilets"]);
    const kindQ = { rules: plan.rules, bbox: q.bbox, fields: ["osm"] };
    const read = async (alt) => {
      let other = 0; // (bytes read but the index's)
      const counted = async (u, o) => { const r = await fetch(u, o); if (!/\/tags\.(\d+\.)?bin/.test(u)) other += (await r.clone().arrayBuffer()).byteLength; return r; };
      forTests.use(await openGoblin("base", { fetch: counted }));
      const { chunks: [c] } = await forTests.pois({ ...kindQ, ...(alt ? { alt } : {}) });
      return [new TextDecoder().decode(c.cols.osm.bytes).split("\u0001").sort(), other];
    };
    forTests.tagMin(0);
    const [a, ab] = await read(null), [b, bb] = await read(plan.alt);
    forTests.tagMin(2 * 1048576);
    assert.deepEqual(b, a);
    assert.equal(a.length, 30);
    assert.ok(bb * 4 < ab, `the kind's blocks not read: ${bb} bytes, not ${ab}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the budget: ranges asked for at once held against it as they start, not counted once they come (#806)", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(o.headers.Range);
    await new Promise((r) => setTimeout(r, 20)); // (none's headers before all are asked for)
    return new Response(new Uint8Array(+b - +a + 1), { status: 206, headers: { "content-length": String(+b - +a + 1) } });
  };
  globalThis.postMessage = () => {}; // (the worker's, to the page: kept, its last ones come later)
  try {
    forTests.use({}, 10000);
    const ranges = [[0, 3999], [4000, 7999], [8000, 11999], [12000, 15999]];
    const got = await forTests.readMap(async () => Promise.allSettled(ranges.map(async ([a, b]) => (await forTests.mapFetch("base/tiles.pack", { headers: { Range: `bytes=${a}-${b}` } })).arrayBuffer()))).catch((e) => e);
    assert.ok(!(got instanceof Error), String(got));
    assert.deepEqual(got.map((r) => r.status), ["fulfilled", "fulfilled", "rejected", "rejected"]);
    assert.match(got[2].reason.message, /over budget: this query needs at least 12 kB, over its 10 kB budget/);
    assert.equal(forTests.spent(), 8000);
  } finally { globalThis.fetch = real; }
});
