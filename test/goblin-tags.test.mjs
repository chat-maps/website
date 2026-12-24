// The tag index (#730): tags.bin, written by goblin-rs kinds (tagindex.rs), read by
// js/goblin/tags.js and js/goblin/index.js query's tagged; the SQL page's has_tag()
// without a kind (js/sql/tables.js pois).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { openGoblin } from "../js/goblin/index.js";
import { murmur3, hashOf } from "../js/goblin/tags.js";
import { matchRules } from "../js/map/core/rules.js";
import { TABLES } from "../js/sql/tables.js";
import { goblin } from "./goblin.helper.mjs";
import { boxOf } from "../js/goblin/tilesbin.js";

test("tags.bin's hash: murmur3, as goblin-rs's (tagindex.rs's test: the same numbers)", () => {
  const b = (s) => new TextEncoder().encode(s);
  assert.equal(murmur3(b(""), 0), 0);
  assert.equal(murmur3(b(""), 1), 0x514e28b7);
  assert.equal(murmur3(b("hello"), 0), 0x248bfa47);
  assert.equal(murmur3(b("The quick brown fox jumps over the lazy dog"), 0), 0x2e4ff723);
  // (Every length's tail, and UTF-8: tagindex.rs's test has these too.)
  assert.deepEqual(["a", "ab", "abc", "abcd", "Café", "東京"].map((s) => murmur3(b(s), 0)), [0x3c2569b2, 0x9bbfd75f, 0xb3dd93fa, 0x43ed676a, 0x14391320, 0x96bf1142]);
  assert.equal(hashOf("hello", 8), 0x24);
  assert.equal(hashOf("hello", 32), 0x248bfa47);
});

// Spread over a few degrees: cafés (some with outdoor seating, some bakeries too, so in
// two kinds), toilets (a few with menstrual products), things of no kind of the copy's
// (a key the copy's kinds aren't of: "~"), and many refs (a key of many values: its
// hashes in chunks).
const records = [];
const at = (i) => [-81 + (i % 40) * 0.1, 43 + Math.floor(i / 40) * 0.1];
for (let i = 0; i < 1200; i++) {
  const tags = i % 3 === 0 ? { amenity: "cafe", ...(i % 2 ? { outdoor_seating: "yes" } : {}), ...(i % 5 === 0 ? { shop: "bakery" } : {}) }
    : i % 3 === 1 ? { amenity: "toilets", ...(i % 50 === 1 ? { "toilets:menstrual_products": "yes" } : {}) }
    : { survey_point: "yes", ref: `SP-${i}` };
  records.push({ t: "n", id: i + 1, tags, p: at(i) });
}
// (A road and a building: not in the copy, so not in the index.)
records.push({ t: "w", id: 5001, tags: { highway: "residential", ref: "SP-2" }, g: { type: "LineString", coordinates: [[-80.5, 43.4], [-80.49, 43.41]] } });
records.push({ t: "w", id: 5002, tags: { building: "yes", "toilets:menstrual_products": "yes" }, g: { type: "Polygon", coordinates: [[[-80.5, 43.4], [-80.4999, 43.4], [-80.4999, 43.4001], [-80.5, 43.4]]] } });

test("tags.bin: a tag's features, anywhere, from the copy's blocks that have it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tags-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    // (Small blocks: many, so a tag's are some of them.)
    // (Small parts too, #743: many, a lookup's pieces in several.)
    // (No widening, #789: the road and building left out, as the copy would a key of theirs.)
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "2", CELL_MAX: "2000", PART_MAX: "300", WIDEN_MAX: "0" }, stdio: "ignore" });
    const kinds = JSON.parse(readFileSync(join(out, "index.json"))).kinds;
    assert.deepEqual(kinds.tags, { parts: kinds.tags.parts, root: kinds.tags.root, version: 2 });
    assert.ok(kinds.tags.parts.length > 3 && kinds.tags.parts[0] === 0, `${kinds.tags.parts.length} parts`);
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch });
    const tiles = await openGoblin("base", { fetch, kinds: Infinity });
    assert.equal(g.hasTags, true);
    const world = [-180, -90, 180, 90], bbox = [-82, 42, -76, 46];
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const copyOf = (t) => [0, 4, 6].includes(t);
    for (const [k, v] of [["outdoor_seating", "yes"], ["toilets:menstrual_products", "yes"], ["toilets:menstrual_products", "*"], ["shop", "bakery"], ["survey_point", "yes"], ["ref", "SP-2"], ["ref", "SP-1199"], ["amenity", "cafe"]]) {
      const filter = matchRules([{ [k]: v }]);
      const a = await g.query({ tagged: [k, v], bbox: world, filter });
      // (The tiles' answer, but for what the copy leaves out: roads and buildings.)
      const b = await tiles.query({ bbox, filter });
      const want = ids(b).filter((id) => !["way/5001", "way/5002"].includes(id));
      assert.ok(want.length > 0, `${k}=${v}`);
      assert.deepEqual(ids(a), want, `${k}=${v}`);
      assert.equal(a.stats.tiles, 0, "no tile read");
      // Counted once each, a café that's a bakery too in its first kind's block alone.
      const c = await g.tagCount(k, v);
      assert.equal(c.records, want.length, `${k}=${v}: counted`);
      assert.ok(c.blocks > 0 && c.blocks <= c.records && c.bytes > 0);
    }
    // A kind's key's tag in its own kind's blocks (#758): the bakeries that are cafés too in
    // shop=bakery's, not read from among the cafés (in theirs: 86% of cafés' bytes; in their own, 48%).
    const bakeries = await g.tagCount("shop", "bakery"), cafes = await g.tagCount("amenity", "cafe");
    assert.ok(bakeries.bytes < cafes.bytes * 0.6, `${bakeries.bytes} of ${cafes.bytes}`);
    // A tag reads only its blocks: menstrual products, much less than cafés.
    const few = await g.tagCount("toilets:menstrual_products", "yes"), many = await g.tagCount("amenity", "toilets");
    assert.ok(few.blocks < many.blocks && few.bytes < many.bytes / 2, `${few.blocks} of ${many.blocks}`);
    // A value no record has, a key no record has: none (a value with another's hash is
    // read, but its rows tested after).
    assert.deepEqual(ids(await g.query({ tagged: ["ref", "SP-1"], bbox: world, filter: matchRules([{ ref: "SP-1" }]) })), []);
    assert.deepEqual(await g.tagCount("nope", "*"), { records: 0, blocks: 0, bytes: 0 });
    // In a box: only what's in it.
    const small = [-81.05, 42.95, -80.45, 43.05];
    const inBox = await g.query({ tagged: ["amenity", "toilets"], bbox: small, filter: matchRules([{ amenity: "toilets" }]) });
    assert.deepEqual(ids(inBox), ids(await tiles.query({ bbox: small, filter: matchRules([{ amenity: "toilets" }]) })));
    // plan: its blocks' bytes, as tagCount says.
    const p = await g.query({ tagged: ["outdoor_seating", "yes"], bbox: world, filter: matchRules([{ outdoor_seating: "yes" }]), plan: true });
    assert.equal(p.bytes, (await g.tagCount("outdoor_seating", "yes")).bytes);
    // A slice of a tag's blocks (the SQL page's has_tag() with a limit: a few at a time):
    // its own records alone, the slices together the whole; what it would read first, its
    // pages, said before they're read.
    const toilets = matchRules([{ amenity: "toilets" }]);
    const fresh = await openGoblin("base", { fetch });
    const whole = await fresh.tagPlan("amenity", "toilets"), one = await fresh.tagPlan("amenity", "toilets", [0, 1]);
    assert.equal(whole.blocks, (await g.tagCount("amenity", "toilets")).blocks);
    assert.ok(whole.blocks > 6, `${whole.blocks} blocks`);
    assert.equal(whole.these, whole.blocks);
    assert.equal(one.these, 1);
    assert.ok(one.pageBytes > 0 && one.pageBytes <= whole.pageBytes && one.pages === 1);
    const all = ids(await g.query({ tagged: ["amenity", "toilets"], bbox: world, filter: toilets }));
    const got = new Set();
    for (let at = 0; at < whole.blocks; at += 3) {
      const part = ids(await g.query({ tagged: ["amenity", "toilets", at, at + 3], bbox: world, filter: toilets }));
      assert.ok(part.length > 0 && part.length < all.length, `blocks ${at}+3: ${part.length} of ${all.length}`);
      for (const id of part) got.add(id);
    }
    assert.deepEqual([...got].sort(), all);
    // (Read once: its pages read already, none to read.)
    assert.equal((await g.tagPlan("amenity", "toilets")).pageBytes, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQL pois: has_tag() without a kind, by the tag index, anywhere or in a big box", () => {
  const plan = (c, bbox = null) => TABLES.pois.plan(c, bbox);
  const tag = (v) => ({ op: "has_tag", v });
  assert.deepEqual(plan({ tags: [tag("website=https://mcdonalds.com/")] }).tagged, ["website", "https://mcdonalds.com/"]);
  assert.deepEqual(plan({ tags: [tag("toilets:menstrual_products")] }).tagged, ["toilets:menstrual_products", "*"]);
  // (Of several, the first with a value; all of them in the rule. In a big box, of keys
  // that aren't a kind's: of one, the kind's, #755, test/sqlanykind.test.mjs.)
  const p = plan({ tags: [tag("changing_table"), tag("brand=Tim Hortons")] }, [-80, 43, -79, 44]);
  assert.deepEqual([p.tagged, p.rules, p.any], [["brand", "Tim Hortons"], [{ changing_table: "*", brand: "Tim Hortons" }], true]);
  assert.equal(plan({ tags: [tag("a=1"), tag("a=2")] }).none, true);
  // A small box: every kind, as before; a kind: the kind's, as before.
  assert.equal(plan({ tags: [tag("amenity=toilets")] }, [-80.5, 43.45, -80.499, 43.451]).tagged, undefined);
  assert.equal(plan({ kind: [{ op: "eq", v: "amenity=toilets" }], tags: [tag("changing_table")] }, [-80, 43, -79, 44]).tagged, undefined);
  // No tag and no box: still needs one.
  assert.equal(plan({}), null);
});

test("tags.bin: a tag's huge shapes, from the tile pack, its parts' starts not read yet", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tags-huge-"));
  try {
    // Four zoom-6 tiles of cafés (in parts, #534), the third with a lake of 4000 points
    // (a huge shape: the copy points at the tile pack's).
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = [];
    let lakeBox;
    for (let k = 0; k < 4; k++) {
      const [w, so, e, n] = boxOf(6, 17 + (k % 2), 23 + (k >> 1));
      const rs = [];
      if (k === 2) {
        const [cx, cy] = [(w + e) / 2, (so + n) / 2], lake = [];
        for (let i = 0; i < 4000; i++) { const a = (2 * Math.PI * i) / 4000; lake.push([cx + 0.5 * Math.cos(a), cy + 0.5 * Math.sin(a)]); }
        lake.push(lake[0]);
        rs.push({ t: "w", id: 9001, tags: { natural: "water", name: "Lake" }, p: [cx, cy], g: { type: "Polygon", coordinates: [lake] } });
        lakeBox = [w, so, e, n];
      }
      for (let i = 0; i < 300; i++) rs.push({ t: "n", id: k * 1000 + i + 1, tags: { amenity: "cafe" }, p: [w + ((i % 20) + 0.5) * (e - w) / 20, so + (Math.floor(i / 20) + 0.5) * (n - so) / 15] });
      writeFileSync(join(dir, `src/tiles/${k + 1}.json.gz`), gzipSync(JSON.stringify(rs)));
      tiles.push({ tip: k + 1, zoom: 6, bbox: [w, so, e, n], features: rs.length });
    }
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const out = join(dir, "out");
    // (Small parts, their starts in tiles.parts.json and the tiles' pieces, #584: a visit
    // knows a part's start only once it's read a tile there.)
    const env = { ...process.env, JOBS: "1", PART_MAX: "3000" };
    goblin(["themed", join(dir, "src"), out], { env, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env, stdio: "ignore" });
    execFileSync("node", [new URL("../tools/goblin/tilesbin.mjs", import.meta.url).pathname, out], { stdio: "ignore" });
    assert.equal(JSON.parse(readFileSync(join(out, "index.json"))).parts.file, "tiles.parts.json");
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = matchRules([{ natural: "water" }]);
    const a = await (await openGoblin("base", { fetch })).query({ tagged: ["natural", "water"], bbox: [-180, -90, 180, 90], filter });
    const b = await (await openGoblin("base", { fetch, kinds: Infinity })).query({ bbox: lakeBox, filter });
    assert.equal(a.features.length, 1);
    assert.equal(a.features[0].geometry.coordinates[0].length, 4001);
    assert.deepEqual(a.features[0].geometry, b.features[0].geometry);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tags.bin: a tag's pages read in runs, not one request each (#757); not across a part's end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tags-runs-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "one")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["themed", join(dir, "src"), join(dir, "parts")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    // (Small blocks, two a page: a tag's blocks on many pages. In one file, and in parts.)
    const env = { ...process.env, BLOCK_KB: "2", CELL_MAX: "2000", TAGS_PAGE: "2" };
    goblin(["kinds", join(dir, "src"), join(dir, "one")], { env, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), join(dir, "parts")], { env: { ...env, PART_MAX: "200" }, stdio: "ignore" });
    // (200 bytes: with zstd, #845, its pages are smaller than gzip's, and at 300 all sat in one part.)
    const tiles = await openGoblin("base", { fetch: fetchOf(join(dir, "one")), kinds: Infinity });
    for (const out of ["one", "parts"].map((d) => join(dir, d))) {
      const asked = [];
      const fetch = (url, o) => (asked.push(url), fetchOf(out)(url, o));
      const g = await openGoblin("base", { fetch });
      const plan = await g.tagPlan("amenity", "toilets");
      assert.ok(plan.pages > 6, `${plan.pages} pages`);
      const parts = JSON.parse(readFileSync(join(out, "index.json"))).kinds.tags.parts;
      if (!parts || parts.length === 1) assert.ok(plan.requests < plan.pages / 3, `${plan.requests} requests for ${plan.pages} pages`);
      else assert.ok(plan.requests > 1 && plan.requests < plan.pages, `${plan.requests} requests for ${plan.pages} pages, ${parts.length} parts`);
      // (What's read: as the plan said, its pages and what's between them.)
      const before = asked.filter((u) => /tags/.test(u)).length;
      const filter = matchRules([{ amenity: "toilets" }]);
      const a = await g.query({ tagged: ["amenity", "toilets"], bbox: [-180, -90, 180, 90], filter });
      const b = await tiles.query({ bbox: [-82, 42, -76, 46], filter });
      assert.deepEqual(a.features.map((f) => f.id).sort(), b.features.map((f) => f.id).sort());
      assert.equal(asked.filter((u) => /tags/.test(u)).length - before, plan.requests);
      assert.equal((await g.tagPlan("amenity", "toilets")).pageBytes, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
function fetchOf(out) {
  return async (url, opts) => {
    const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
}
