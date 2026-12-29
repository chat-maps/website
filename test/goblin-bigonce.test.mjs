// A huge shape in two tiles (a lake across their edge, as GeoDesk keeps it), written once (#930):
// the second tile's head points at the first's copy, its at negative, from its own start. Read
// from either tile, both, and the by-kind copy: the same shape.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { goblin } from "./goblin.helper.mjs";
import { unpackSync } from "../tools/goblin/pack.mjs";
const { openGoblin } = await import("../js/goblin/index.js");
const { filterFor } = await import("../js/shared/filters.js");

const circle = (x, y, r, n) => Array.from({ length: n + 1 }, (_, i) => [x + r * Math.cos((i % n) / n * 2 * Math.PI), y + 0.5 * r * Math.sin((i % n) / n * 2 * Math.PI)]);
const box = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
// (Across x = -80.5, two tiles' edge.)
const lake = circle(-80.5, 43.5, 0.2, 4000), pond = (x) => circle(x, 43.45, 0.001, 8);
const lakeRec = { t: "w", id: 9, tags: { natural: "water", water: "lake", name: "Big Lake" }, p: [-80.5, 43.5], b: box(lake), g: { type: "Polygon", coordinates: [lake] } };
const tiles = [
  { tip: 1, bbox: [-82, 42, -80.5, 45], recs: [lakeRec, { t: "w", id: 11, tags: { natural: "water", name: "West Pond" }, p: [-81, 43.45], b: box(pond(-81)), g: { type: "Polygon", coordinates: [pond(-81)] } }] },
  { tip: 2, bbox: [-80.5, 42, -79, 45], recs: [lakeRec, { t: "w", id: 12, tags: { natural: "water", name: "East Pond" }, p: [-80, 43.45], b: box(pond(-80)), g: { type: "Polygon", coordinates: [pond(-80)] } }] },
];
const points = (g) => JSON.stringify(g.coordinates).split("],[").length;

test("goblin: a huge shape in two tiles, written once; read from either, both, and the by-kind copy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bigonce-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    for (const t of tiles) writeFileSync(join(dir, `src/tiles/${t.tip}.json.zst`), zstdCompressSync(JSON.stringify(t.recs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map((t) => ({ tip: t.tip, zoom: 6, bbox: t.bbox, features: t.recs.length })) }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    const [a, b] = [1, 2].map((tip) => index.tiles.find((t) => t.tip === tip));
    // (Its bytes once: in the tile written first. The other's head lists it, at its copy.)
    const [first, second] = a.offset < b.offset ? [a, b] : [b, a];
    assert.ok(first.big > 0, "the first tile has its bytes");
    assert.equal(second.big, 0, "the second hasn't them again");
    const pack = readFileSync(join(out, "tiles.pack"));
    const headOf = (t) => JSON.parse(unpackSync(pack.subarray(t.offset, t.offset + t.head)));
    const mine = headOf(first).big.filter((e) => e[2] === "g"), theirs = headOf(second).big.filter((e) => e[2] === "g");
    assert.equal(theirs.length, 1);
    assert.ok(theirs[0][3] < 0, "its at, from its own start, back to the first's");
    const end = first.offset + first.head + first.wayNames + first.chunks.reduce((n, c) => n + c, 0);
    assert.equal(second.offset + theirs[0][3], end + mine[0][3], "the same bytes");
    assert.equal(theirs[0][4], mine[0][4]);
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const filter = filterFor(["rules", [{ natural: "water" }]]);
    for (const copy of [false, true]) {
      for (const [what, bbox] of [["the west tile", [-81.2, 43, -80.6, 44]], ["the east tile", [-80.4, 43, -79.8, 44]], ["both", [-81.2, 43, -79.8, 44]]]) {
        const g = await openGoblin("base", { fetch, kinds: copy ? 0 : Infinity, choose: !copy });
        const fc = await g.query({ bbox, filter, copy });
        const lakes = fc.features.filter((f) => f.properties.name === "Big Lake");
        assert.equal(lakes.length, 1, `${what}${copy ? ", the copy" : ""}: the lake once`);
        assert.equal(points(lakes[0].geometry), 4001, `${what}${copy ? ", the copy" : ""}: its whole shape`);
        // (Read once, from one place: the same start, whichever tile lists it.)
        const shapeReads = fc.stats.reads.filter(([label]) => /\|b\d+$/.test(label));
        assert.equal(new Set(shapeReads.map(([label]) => label)).size, shapeReads.length);
        assert.ok(shapeReads.length <= 2, `${what}: ${shapeReads.length} shape reads`); // (its shape, and its coarse outline if asked)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goblin: the by-kind copy's records filed by themed (KINDS_TOO=1), or by kinds: the same files", () => {
  const dir = mkdtempSync(join(tmpdir(), "bigonce-"));
  try {
    const src = join(dir, "src");
    mkdirSync(join(src, "tiles"), { recursive: true });
    const roads = [
      { t: "w", id: 20, tags: { highway: "residential", name: "A Road" }, p: [-81.5, 43], b: [-81.6, 43, -81.5, 43], g: { type: "LineString", coordinates: [[-81.6, 43], [-81.5, 43]] } },
      { t: "w", id: 21, tags: { highway: "cycleway", "cycleway:both": "lane" }, p: [-81.5, 43.1], b: [-81.6, 43.1, -81.5, 43.1], g: { type: "LineString", coordinates: [[-81.6, 43.1], [-81.5, 43.1]] } },
    ];
    tiles.forEach((t, i) => writeFileSync(join(src, `tiles/${t.tip}.json.zst`), zstdCompressSync(JSON.stringify([...t.recs, ...(i ? [] : roads)]))));
    writeFileSync(join(src, "index.json"), JSON.stringify({ source: { guid: "g" }, tiles: tiles.map((t) => ({ tip: t.tip, zoom: 6, bbox: t.bbox, features: 4 })) }));
    const build = (name, too, more = {}) => {
      const out = join(dir, name), env = { ...process.env, JOBS: "2", ...(too ? { KINDS_TOO: "1" } : {}), ...more };
      goblin(["themed", src, out], { env, stdio: "ignore" });
      const filed = existsSync(join(out, "kinds.tmp/early.json"));
      const index = JSON.parse(readFileSync(join(out, "index.json")));
      goblin(["kinds", src, out], { env, stdio: "ignore" });
      return { filed, index, files: Object.fromEntries(readdirSync(out).sort().filter((f) => !f.startsWith("keycounts")).map((f) => [f, readFileSync(join(out, f)).toString("base64")])), keys: JSON.parse(unpackSync(readFileSync(join(out, "keycounts.json.zst")))) };
    };
    const without = build("without", false);
    assert.equal(without.filed, false);
    // (As the build counts them, in the sidecar; then other counts, so kinds makes them again.)
    const counted = (keys, kindKeys = without.index.kindKeys) => writeFileSync(join(src, "counted.json.zst"), zstdCompressSync(JSON.stringify({ kindKeys, keys })));
    counted(without.keys);
    const early = build("early", true);
    assert.equal(early.filed, true);
    assert.deepEqual(early.files, without.files);
    counted(without.keys, { roads: { total: 1, keys: { highway: 1 } } });
    const again = build("again", true);
    assert.equal(again.filed, true);
    assert.deepEqual(again.files, without.files);
    // (DROP_TILES=1, a small disk's: the sidecar's tiles gone once read. The copy is what themed
    // chose, whatever the packs would say now; and with neither tiles nor its records, kinds stops.)
    counted(without.keys);
    const dropped = build("dropped", true, { DROP_TILES: "1" });
    assert.deepEqual(readdirSync(join(src, "tiles")), []);
    assert.deepEqual(dropped.files, without.files);
    assert.throws(() => goblin(["kinds", src, join(dir, "dropped")], { env: process.env, stdio: "ignore" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
