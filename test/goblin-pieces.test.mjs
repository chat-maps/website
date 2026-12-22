// goblin-10: a tile's poi in pieces by kind (js/goblin/themes.js poiPieces), built by
// goblin-rs themed and read by js/goblin/index.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { poiPieces, MAX_PIECES } from "../js/goblin/themes.js";
import { goblin } from "./goblin.helper.mjs";

const KINDS = [["amenity", "cafe"], ["amenity", "school"], ["amenity", "bank"], ["amenity", "hospital"], ["shop", "bakery"], ["shop", "books"], ["tourism", "hotel"], ["leisure", "park"], ["craft", "brewery"]];
// 900 places in a tile, of each kind in turn: several pieces' worth.
const records = Array.from({ length: 900 }, (_, i) => {
  const [k, v] = KINDS[i % KINDS.length];
  return { t: i % 3 ? "n" : "w", id: i + 1, tags: { [k]: v, name: `Place number ${i} on a street with a long name` }, p: [-80.5 + (i % 30) * 0.001, 43.4 + Math.floor(i / 30) * 0.001], b: null };
}).map(({ b, ...r }) => r);

test("goblin pieces: each kind in a row, at most MAX_PIECES pieces, every record once", () => {
  const pieces = poiPieces(records);
  assert.ok(pieces.length > 2 && pieces.length <= MAX_PIECES);
  assert.equal(pieces.flat().length, records.length);
  const kinds = pieces.flat().map((r) => Object.entries(r.tags)[0].join("="));
  assert.deepEqual(kinds, [...kinds].sort());
  // A tile's poi far over MAX_PIECES pieces' worth: still MAX_PIECES at most.
  const many = Array.from({ length: 5000 }, (_, i) => ({ t: "n", id: i, tags: { amenity: `kind_${i}`, name: "x".repeat(100) }, p: [0, 0] }));
  assert.ok(poiPieces(many).length <= MAX_PIECES);
});

test("goblin pieces: a query reads the pieces its kind is in, and finds what the whole poi has", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pieces-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-80.6, 43.3, -80.4, 43.5], features: records.length }] }));
    const root = new URL("..", import.meta.url).pathname;
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" } });
    goblin(["columns", join(dir, "out"), join(dir, "out")], { stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(dir, "out/index.json")));
    assert.equal(index.format, "goblin-14");
    assert.ok(index.tiles[0].pieces.length > 2);
    const fetch = async (url, opts) => {
      const all = readFileSync(join(dir, "out", url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const bbox = [-80.7, 43.2, -80.3, 43.6];
    const poi = index.tiles[0].chunks[0];
    for (const columns of [0, Infinity]) {
      for (const [k, v] of KINDS) {
        const g = await openGoblin("base", { fetch, columns });
        const fc = await g.query({ bbox, filter: (t) => t[k] === v });
        const want = records.filter((r) => r.tags[k] === v).map((r) => `${r.t === "n" ? "node" : "way"}/${r.id}`).sort();
        assert.deepEqual(fc.features.map((f) => f.id).sort(), want, `${k}=${v}`);
        const read = fc.stats.reads.filter(([key]) => key.includes(":0.")).reduce((n, [, b]) => n + b, 0);
        assert.ok(read > 0 && read < poi, `${k}=${v}: ${read} of ${poi} bytes of poi`);
      }
      // By name (the head's name filters say "poi"): every piece.
      const g = await openGoblin("base", { fetch, columns });
      const fc = await g.query({ bbox, filter: (t) => t.name === "Place number 7 on a street with a long name", names: ["Place number 7"] });
      assert.deepEqual(fc.features.map((f) => f.id), ["node/8"]);
      // A second query reads the rest of the poi; a third reads nothing more.
      const h = await openGoblin("base", { fetch, columns });
      await h.query({ bbox, filter: (t) => t.amenity === "cafe" });
      await h.query({ bbox, filter: (t) => t.shop === "books" });
      const third = await h.query({ bbox, filter: (t) => t.leisure === "park" });
      assert.equal(third.stats.reads.filter(([key, , net]) => key.includes(":0.") && net).length, 0);
      assert.equal(third.features.length, 100);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goblin pieces in blocks (#724): a small box reads the blocks it meets, the same features", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pieces-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    // (Its tile's box on the grid, for tiles.bin.)
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-80.50781, 43.38908, -80.41992, 43.45292], features: records.length }] }));
    // (Blocks of 300 bytes: each piece in several. BLOCK=0: none, to compare.)
    for (const [out, BLOCK] of [["blocks", "300"], ["whole", "0"]]) goblin(["themed", join(dir, "src"), join(dir, out)], { env: { ...process.env, JOBS: "1", BLOCK }, stdio: "ignore" });
    const t = JSON.parse(readFileSync(join(dir, "blocks/index.json"))).tiles[0];
    assert.ok(t.blocks[0].length > t.pieces.length, "pieces cut in blocks");
    assert.equal(t.blocks[0].reduce((n, b) => n + b[0], 0), t.chunks[0], "poi's blocks are its pieces");
    assert.ok(!JSON.parse(readFileSync(join(dir, "whole/index.json"))).tiles[0].blocks);
    // (Read back from tiles.bin, version 3.)
    execFileSync("node", [new URL("../tools/goblin/tilesbin.mjs", import.meta.url).pathname, join(dir, "blocks")], { stdio: "ignore" });
    assert.equal(gunzipSync(readFileSync(join(dir, "blocks/tiles.bin")))[0], 3);
    const open = (out) => openGoblin("base", { columns: Infinity, fetch: async (url, opts) => {
      const all = readFileSync(join(dir, out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    } });
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const small = [-80.5, 43.4, -80.495, 43.405];
    // (What it reads, as planned: the blocks it meets. Read, the blocks between those too,
    // where they're less than a request's cost apart, as here: GAP.)
    for (const filter of [Object.assign(() => true, { keys: [] }), (tags) => tags.amenity === "cafe"]) {
      const a = await (await open("blocks")).query({ bbox: small, filter }), b = await (await open("whole")).query({ bbox: small, filter });
      assert.ok(ids(a).length > 0);
      assert.deepEqual(ids(a), ids(b));
      const p = await (await open("blocks")).query({ bbox: small, filter, plan: true });
      const whole = await (await open("blocks")).query({ bbox: [-81, 43, -80, 44], filter, plan: true });
      assert.ok(p.themes.poi < whole.themes.poi / 3, `${p.themes.poi} of ${whole.themes.poi}`);
    }
    // The whole box: every block, and everything.
    assert.equal((await (await open("blocks")).query({ bbox: [-81, 43, -80, 44], filter: Object.assign(() => true, { keys: [] }) })).features.length, records.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
