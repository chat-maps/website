// goblin-17 (#1390): a tile's poi in blocks of what's near by, each in one of the tile's areas,
// built by goblin-rs themed and read by js/goblin/index.js.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";
import { columnFromX, rowFromY, xFromLon, yFromLat } from "../js/gob/mercator.js";
import { openGoblin } from "../js/goblin/index.js";
import { MAX_AREAS, pieceBits } from "../js/goblin/themes.js";
import { openSql } from "../tools/sql/index.mjs";
import { goblin, served } from "./goblin.helper.mjs";

const KINDS = [["amenity", "cafe"], ["amenity", "school"], ["shop", "bakery"], ["tourism", "hotel"], ["leisure", "park"], ["craft", "brewery"]];
// 12,000 places in a tile, of each kind in turn all over it; and a few monuments in its south west.
const SIDE = 110;
const TILE = boxOf(10, columnFromX(xFromLon(-80.5), 10), rowFromY(yFromLat(43.4), 10)), [W, S] = TILE, w = TILE[2] - W, h = TILE[3] - S;
const part = (x0, y0, x1, y1) => [W + x0 * w, S + y0 * h, W + x1 * w, S + y1 * h]; // (of the tile)
const within = ([w, s, e, n], [x, y]) => x >= w && x <= e && y >= s && y <= n;
const records = Array.from({ length: SIDE * SIDE }, (_, i) => {
  const [k, v] = KINDS[i % KINDS.length], x = i % SIDE, y = Math.floor(i / SIDE);
  // (Names that don't compress to nothing: the poi of several blocks.)
  const name = `${v} ${((i * 2654435761) >>> 0).toString(36)} ${((i * 40503 + 7) ** 2 % 4294967291).toString(36)}`;
  return { t: "n", id: i + 1, tags: { [k]: v, name, ...(x < 5 && y < 5 && { historic: "monument" }) }, p: [W + (x + 0.5) * w / SIDE, S + (y + 0.5) * h / SIDE].map((v) => Math.round(v * 1e6) / 1e6) };
});
const WHOLE = part(-0.1, -0.1, 1.1, 1.1), NEAR = part(0.451, 0.451, 0.549, 0.549), AWAY = part(0.751, 0.151, 0.849, 0.249);

const dir = mkdtempSync(join(tmpdir(), "pieces-"));
after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, "src/tiles"), { recursive: true });
writeFileSync(join(dir, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(records)));
writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 10, bbox: TILE, features: records.length }] }));
goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1", BLOCK: "4096" } });
goblin(["columns", join(dir, "out"), join(dir, "out")], { stdio: "ignore" });
const index = JSON.parse(readFileSync(join(dir, "out/index.json")));
const [t] = index.tiles;
const fetch = async (url, opts) => {
  const all = readFileSync(join(dir, "out", url.slice("base".length).split("?")[0]));
  const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
  return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
};
// (Its poi's bytes, over the network.)
const poiRead = (fc) => fc.stats.reads.filter(([key, , net]) => key.includes(":0.") && net).reduce((n, [, b]) => n + b, 0);
const ids = (fc) => fc.features.map((f) => f.properties["@id"]).sort((a, b) => a - b);

test("goblin pieces: blocks of a few areas, each area's in a row", () => {
  assert.equal(index.format, "goblin-17");
  assert.equal(t.pieces.reduce((a, b) => a + b, 0), t.chunks[0]);
  assert.equal(t.pieceAreas.length, t.pieces.length);
  assert.deepEqual(t.pieceAreas, [...t.pieceAreas].sort((a, b) => a - b));
  const areas = new Set(t.pieceAreas);
  assert.ok(areas.size > 2 && areas.size <= MAX_AREAS && t.pieces.length > areas.size, `${t.pieces.length} pieces in ${areas.size} areas`);
  assert.deepEqual([...areas], Array.from(areas, (_, i) => i));
  assert.equal(pieceBits(t).toString(2).replaceAll("0", "").length, areas.size);
});

test("goblin pieces: a small box reads what's near it, a rare tag the areas that have it", async () => {
  for (const columns of [0, Infinity]) {
    const open = () => openGoblin("base", { fetch, columns });
    // All over the tile: all of it, and nothing missed.
    for (const [k, v] of KINDS) {
      const fc = await (await open()).query({ bbox: WHOLE, filter: (t) => t[k] === v });
      assert.deepEqual(ids(fc), records.filter((r) => r.tags[k] === v).map((r) => r.id), `${k}=${v}`);
    }
    // A small box: a few blocks.
    const g = await open();
    const near = await g.query({ bbox: NEAR, filter: () => true, everything: true });
    assert.deepEqual(ids(near), records.filter((r) => within(NEAR, r.p)).map((r) => r.id));
    assert.ok(poiRead(near) > 0 && poiRead(near) < t.chunks[0] / 3, `${poiRead(near)} of ${t.chunks[0]}`);
    // Again, another tag: nothing more. And a box elsewhere: what is there, not the rest of the tile.
    assert.equal(poiRead(await g.query({ bbox: NEAR, filter: (t) => t.shop === "bakery" })), 0);
    const away = poiRead(await g.query({ bbox: AWAY, filter: () => true, everything: true }));
    assert.ok(away > 0 && away < t.chunks[0] / 3, `${away} of ${t.chunks[0]}`);
    // A tag in one corner, looked for in the whole tile: by the head's word, that corner's areas.
    const rare = await (await open()).query({ bbox: WHOLE, filter: (t) => t.historic === "monument" });
    assert.equal(rare.features.length, 25);
    assert.ok(poiRead(rare) > 0 && poiRead(rare) < t.chunks[0] / 2, `${poiRead(rare)} of ${t.chunks[0]}`);
  }
});

test("goblin pieces: SQL finds the same, and in a small box reads less", async () => {
  const b = await served([{ tip: 1, zoom: 10, bbox: TILE, records }], { env: { BLOCK: "4096" } });
  try {
    const ask = async (where) => { const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 }); try { return await e.query(`select osm from pois where ${where} order by lat, lon`); } finally { await e.close(); } };
    const inBox = ([w, s, e, n]) => `lon between ${w} and ${e} and lat between ${s} and ${n}`;
    const near = await ask(inBox(NEAR));
    assert.deepEqual(near.rows.flat(), records.filter((r) => within(NEAR, r.p)).map((r) => `n${r.id}`));
    const rare = await ask(`${inBox(WHOLE)} and tags->>'historic' = 'monument'`);
    assert.equal(rare.rows.length, 25);
    const all = await ask(inBox(WHOLE));
    assert.equal(all.rows.length, records.length);
    assert.ok(near.bytes < all.bytes / 2, `${near.bytes} of ${all.bytes}`);
  } finally { b.close(); }
});
