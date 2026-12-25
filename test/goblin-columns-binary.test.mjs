// Head columns in binary (#551): goblin-rs columns' blocks, read back as the lines they
// were (js/goblin/columns.js decodeBlock), the huge shapes' too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { BIG, decodeBlock } from "../js/goblin/columns.js";
import { goblin } from "./goblin.helper.mjs";
import { unpackSync } from "../tools/goblin/unpack.mjs";

test("goblin columns: in binary, the huge shapes' with their tags and boxes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "colbin-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // A lake of 4000 points (a huge shape), and cafés and named parks around it.
    const ring = [];
    for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([-80.5 + 0.2 * Math.cos(a), 43.5 + 0.1 * Math.sin(a)]); }
    ring.push(ring[0]);
    const lakeTags = { natural: "water", water: "lake", name: "Lake Ü", "name:fr": "Lac Ü" };
    const rs = [{ t: "w", id: 9, tags: lakeTags, p: [-80.5, 43.5], g: { type: "Polygon", coordinates: [ring] } }];
    // (And one with a box, as a relation's has.)
    rs.push({ t: "r", id: 11, tags: { natural: "water" }, p: [-79.5, 44.5], b: [-79.70001, 44.4, -79.3, 44.60002], g: { type: "Polygon", coordinates: [ring.map(([x, y]) => [x + 1, y + 1])] } });
    for (let i = 0; i < 60; i++) rs.push({ t: "n", id: 100 + i, tags: i % 2 ? { amenity: "cafe" } : { leisure: "park", name: `Park ${i}` }, p: [-81 + i * 0.02, 43 + (i % 7) * 0.1] });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: rs.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    goblin(["columns", out, out], { stdio: "ignore" });
    assert.equal(JSON.parse(readFileSync(join(out, "index.json"))).columns.binary, 1);
    const lines = decodeBlock(unpackSync(readFileSync(join(out, "columns.0.pack"))), true);
    const big = lines.find((l) => l[0] === BIG);
    assert.ok(big, "the huge shapes' line");
    const [type, id, kind, at, length, tags, bbox] = big[2].find((e) => e[0] === "w");
    assert.deepEqual([type, id, typeof kind, typeof at, length > 0], ["w", 9, "string", "number", true]);
    // (And its area, the build's, #856: the shape is read apart.)
    const { "@size": size, ...own } = tags;
    assert.deepEqual(own, lakeTags);
    assert.match(size, /^\d+$/);
    assert.equal(bbox, null, "without a box");
    const boxed = big[2].find((e) => e[0] === "r");
    assert.ok(boxed, JSON.stringify(big[2].map((e) => e.slice(0, 5))));
    for (const [i, x] of boxed[6].entries()) assert.equal(x, [-79.70001, 44.4, -79.3, 44.60002][i], `${boxed[6]}`);
    // Each value, named or not, and without the key, as written.
    const leisure = lines.find((l) => l[0] === "leisure")[2];
    assert.deepEqual(leisure.map((e) => e[0]).sort((a, b) => String(a).localeCompare(String(b))), [null, "park"]);
    assert.ok(lines.find((l) => l[0] === "name")[2].some((e) => e[0] === true), "a key a probe strips: some value");
    // (A value whose named things are fewer: its named types and themes too, the lake's.)
    assert.deepEqual(lines.find((l) => l[0] === "natural")[2].find((e) => e[0] === "water"), ["water", 6, 16, 2, 16]);
    // Read by the columns: the lake, whole.
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch, columns: 0, kinds: Infinity });
    const r = await g.query({ bbox: [-82, 42, -79, 45], filter: Object.assign((t) => t.natural === "water", { keys: ["natural"] }) });
    assert.deepEqual(r.features.map((f) => f.id).sort(), ["relation/11", "way/9"]);
    assert.equal(r.features.find((f) => f.id === "way/9").geometry.coordinates[0].length, 4001);
    // Its directory in pieces (#552): a query reads its keys' pieces, not the whole; the
    // same features. (A block a line, and small pieces: several.)
    const small = join(dir, "small");
    goblin(["themed", join(dir, "src"), small], { env: { ...process.env, JOBS: "1" } });
    goblin(["columns", small, small], { env: { ...process.env, BLOCK_KB: "0.001", DIR_PIECE: "16" }, stdio: "ignore" });
    const pieces = JSON.parse(readFileSync(join(small, "index.json"))).columns.pieces.columns;
    assert.ok(!existsSync(join(small, "columns.json")) && !existsSync(join(small, "counts.json")));
    assert.ok(pieces.root.length >= 4, `${pieces.root.length} pieces`);
    const asked = [];
    const fetchSmall = async (url, opts) => {
      const file = url.slice("base/".length).split("?")[0];
      asked.push(file);
      const all = readFileSync(join(small, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    for (const [k, v] of [["natural", "water"], ["amenity", "cafe"], ["leisure", "park"]]) {
      const filter = Object.assign((t) => t[k] === v, { keys: [k] });
      const q = { bbox: [-82, 42, -79, 45], filter };
      const whole = await (await openGoblin("base", { fetch: fetchSmall, columns: Infinity, kinds: Infinity })).query(q);
      asked.length = 0;
      const got = await (await openGoblin("base", { fetch: fetchSmall, columns: 0, kinds: Infinity })).query(q);
      assert.ok(got.features.length > 0);
      assert.deepEqual(got.features.map((f) => f.id).sort(), whole.features.map((f) => f.id).sort(), k);
      assert.ok(asked.includes("columns.pieces.bin"), asked.join());
      const read = got.stats.reads.filter(([key]) => key.startsWith("base|cdir ")).reduce((n, [, m]) => n + m, 0);
      const all = pieces.root.reduce((n, r) => n + r[4], 0);
      assert.ok(read > 0 && read < all, `${k}: ${read} of ${all}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A descriptive key's column (brand, operator, addr:*: heads keep no values for them) says where
// the key is found: a query on it reads those themes, not every theme the tile has.
test("goblin columns: a descriptive key's column, where it's found, not everywhere", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coldesc-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const rs = [];
    for (let i = 0; i < 40; i++) rs.push({ t: "n", id: 100 + i, tags: { amenity: "cafe", brand: `Brand ${i % 3}` }, p: [-81 + i * 0.02, 43.1] });
    for (let i = 0; i < 40; i++) rs.push({ t: "w", id: 200 + i, tags: { highway: "residential", name: `Street ${i}` }, p: [-81 + i * 0.02, 43.5], g: { type: "LineString", coordinates: [[-81 + i * 0.02, 43.5], [-80.99 + i * 0.02, 43.51]] } });
    for (let i = 0; i < 40; i++) rs.push({ t: "w", id: 300 + i, tags: { building: "house" }, p: [-81 + i * 0.02, 43.8], g: { type: "Polygon", coordinates: [[[-81 + i * 0.02, 43.8], [-80.999 + i * 0.02, 43.8], [-80.999 + i * 0.02, 43.801], [-81 + i * 0.02, 43.8]]] } });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: rs.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["columns", out, out], { stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const q = { bbox: [-82, 42, -79, 45], filter: Object.assign((t) => t.brand === "Brand 1", { keys: ["brand"] }), shapes: false };
    const themes = (r) => new Set(r.stats.reads.map(([k]) => k.split("|")[1]).filter((k) => /^\d+:\d/.test(k)).map((k) => k.split(":")[1].replace(/[b.].*$/, "")));
    const byCols = await (await openGoblin("base", { fetch, columns: 0, kinds: Infinity })).query(q);
    const byHeads = await (await openGoblin("base", { fetch, columns: Infinity, kinds: Infinity })).query(q);
    assert.deepEqual(byCols.features.map((f) => f.id).sort(), byHeads.features.map((f) => f.id).sort());
    assert.ok(byCols.features.length > 10);
    assert.deepEqual([...themes(byCols)], [...themes(byHeads)], "the themes the heads say, only");
    assert.equal(themes(byCols).size, 1, "the cafés' theme");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
