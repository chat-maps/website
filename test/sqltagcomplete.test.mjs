// SPDX-License-Identifier: AGPL-3.0-only
// has_tag() alone, anywhere (#789): the tag index answers only for a key it has every
// feature of. A key with few outside the themes the copy holds whole is held whole too
// (goblin-rs themed keycounts.json.zst, kinds WIDEN_MAX): its strays copied in. Any other:
// refused (js/sql/reader.js pois), not part of the answer, unless another tag of the query's
// is one it has whole, or a limit's rows are found anyway (#872).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";
import { unpackSync } from "../tools/goblin/unpack.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { forTests } = await import("../js/sql/reader.js");

// Cafés with a brand, and one building with it too (a stray: copied in); and a surface,
// mostly on roads (not: refused).
const records = [];
const at = (i) => [-80.6 + (i % 20) * 0.01, 43.3 + Math.floor(i / 20) * 0.01];
for (let i = 0; i < 200; i++) records.push({ t: "n", id: i + 1, tags: { amenity: "cafe", brand: "Joe", ...(i < 10 ? { surface: "paved" } : {}), ...(i % 99 === 0 ? { wifi: "slow" } : {}) }, p: at(i) });
const square = (x, y) => ({ type: "Polygon", coordinates: [[[x, y], [x + 0.0001, y], [x + 0.0001, y + 0.0001], [x, y]]] });
records.push({ t: "w", id: 5002, tags: { building: "yes", brand: "Joe" }, p: [-80.5, 43.4], b: [-80.5, 43.4, -80.4999, 43.4001], g: square(-80.5, 43.4) });
for (let i = 0; i < 300; i++) { const [x, y] = at(i); records.push({ t: "w", id: 6000 + i, tags: { highway: "service", surface: "asphalt" }, g: { type: "LineString", coordinates: [[x, y], [x + 0.001, y]] } }); }

test("has_tag anywhere: a key with few strays copied whole, answered; one mostly outside, refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tagcomplete-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const counts = JSON.parse(unpackSync(readFileSync(join(out, "keycounts.json.zst"))));
    assert.deepEqual([counts.brand, counts.surface], [[200, 1], [10, 300]]);
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "2" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch });
    assert.deepEqual([await g.tagComplete("brand"), await g.tagComplete("surface"), await g.tagComplete("amenity"), await g.tagComplete("nowhere")], [true, false, true, false]);
    const pois = async (k, v) => {
      forTests.use(await openGoblin("base", { fetch }));
      const { chunks: [c] } = await forTests.pois({ rules: [{ [k]: v }], anyKind: true, tagged: [k, v], fields: ["osm"] });
      return c.n ? new TextDecoder().decode(c.cols.osm.bytes).split("\u0001") : [];
    };
    const brand = await pois("brand", "Joe");
    assert.equal(brand.length, 201);
    assert.ok(brand.includes("w5002"), "the building, copied in");
    await assert.rejects(pois("surface", "*"), /has_tag\(tags, 'surface'\) needs a box/);
    // (#872: with another tag the index has whole, by its blocks: every row has both.)
    const both = async (rule, tagged, limit = null) => {
      forTests.use(await openGoblin("base", { fetch }));
      const { chunks: [c] } = await forTests.pois({ rules: [rule], anyKind: true, tagged, fields: ["osm"], ...(limit ? { limit } : {}) });
      return c.n ? new TextDecoder().decode(c.cols.osm.bytes).split("\u0001") : [];
    };
    assert.equal((await both({ surface: "paved", amenity: "cafe" }, ["surface", "paved"])).length, 10);
    // (#872: a limit, and no such key: as many as it asks for found, the answer; fewer, refused.)
    assert.ok((await both({ surface: "paved" }, ["surface", "paved"], 5)).length >= 5);
    await assert.rejects(both({ surface: "paved" }, ["surface", "paved"], 20), /needs a box .*With the limit: 10 found in the tag index, of the 20 asked for/);
    await assert.rejects(both({ surface: "asphalt" }, ["surface", "asphalt"], 1), /With the limit: 0 found/);
    // In a box (#1035): a tag the index has whole by whichever reads less, the index not even
    // needing the tiles listed; the same rows. One it hasn't, by the tiles, whatever they cost.
    const box = [-80.6, 43.3, -80.45, 43.45];
    const inBox = async (rule, tagged, dear, more = {}) => {
      const urls = [];
      forTests.tilesDear(...dear);
      forTests.use(await openGoblin("base", { fetch: (u, o) => { urls.push(u); return fetch(u, o); } }));
      const { chunks: [c] } = await forTests.pois({ rules: [rule], anyKind: true, tagged, bbox: box, fields: ["osm"], ...more });
      return { osm: c.n ? new TextDecoder().decode(c.cols.osm.bytes).split("\u0001").sort() : [], tags: urls.some((u) => /\/tags\.(\d+\.)?bin/.test(u)), tiles: urls.some((u) => /\/(tiles|columns)\.(\d+\.)?(pack|bin)/.test(u)) };
    };
    try {
      const tiles = await inBox({ brand: "Joe" }, ["brand", "Joe"], [Infinity, Infinity]);
      assert.deepEqual([tiles.tags, tiles.tiles], [false, true]);
      assert.ok(tiles.osm.includes("w5002") && tiles.osm.length > 50 && tiles.osm.length < 201);
      const first = await inBox({ brand: "Joe" }, ["brand", "Joe"], [0, Infinity]);
      assert.deepEqual(first, { osm: tiles.osm, tags: true, tiles: false });
      assert.deepEqual((await inBox({ brand: "Joe" }, ["brand", "Joe"], [Infinity, 0])).osm, tiles.osm);
      const paved = await inBox({ surface: "*" }, ["surface", "*"], [Infinity, Infinity]);
      assert.ok(paved.osm.length > 100);
      for (const dear of [[0, Infinity], [Infinity, 0], [0, 0]]) assert.deepEqual((await inBox({ surface: "*" }, ["surface", "*"], dear)).osm, paved.osm);
      // (A ring, intersects()'s: by the tiles, as the index's are by their points.)
      assert.equal((await inBox({ brand: "Joe" }, ["brand", "Joe"], [0, 0], { ring: true })).tags, false);
    } finally { forTests.tilesDear(); }
    // (What the index says it needs is what it reads, what's between its blocks too.)
    let got = 0;
    const g2 = await openGoblin("base", { fetch: async (u, o) => { const r = await fetch(u, o); if (/\/kinds\.(\d+\.)?pack/.test(u)) got += (await r.clone().arrayBuffer()).byteLength; return r; } });
    const tagged = { tagged: ["wifi", "slow"], bbox: box, filter: (t) => t.wifi === "slow", shapes: false };
    const said = (await g2.query({ ...tagged, plan: true })).bytes;
    assert.equal(got, 0);
    await g2.query(tagged);
    assert.ok(got > 0);
    assert.equal(said, got);
    assert.ok(said > (await g2.tagCount("wifi", "slow")).bytes, "blocks apart, read as one");
    // (A kind's query: the building not in it, filed under "~", not a kind's.)
    forTests.use(await openGoblin("base", { fetch }));
    const { chunks: [c] } = await forTests.pois({ rules: [{ amenity: "cafe" }], bbox: [-82, 42, -76, 46], fields: ["osm"] });
    assert.equal(c.n, 200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
