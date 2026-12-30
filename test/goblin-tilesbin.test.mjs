// A goblin sidecar's tiles in tiles.bin (#329): js/goblin/tilesbin.js, written by
// tools/goblin/tilesbin.mjs and read by js/goblin/index.js and tools/goblin/indexfile.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { encodeTiles, decodeTiles, boxOf, piecesOf, encodePiece, decodePiece } from "../js/goblin/tilesbin.js";
import { columnFromX, rowFromY, xFromLon, yFromLat } from "../js/gob/mercator.js";
import { pieceBits } from "../js/goblin/themes.js";
import { openGoblin } from "../js/goblin/index.js";
import { readIndex, writeIndex } from "../tools/goblin/indexfile.mjs";
import { goblin } from "./goblin.helper.mjs";

const at = (zoom, lon, lat) => (zoom ? boxOf(zoom, columnFromX(xFromLon(lon), zoom), rowFromY(yFromLat(lat), zoom)) : boxOf(0, 0, 0));

test("tiles.bin: the tiles back as listed", () => {
  const spots = [[0, 0, 0], [3, -120, 50], [9, -79.4, 43.7], [9, 151.2, -33.9], [5, -0.1, 51.5], [12, 139.7, 35.7], [9, -79.3, 43.6]];
  let offset = 0;
  const tiles = spots.map(([zoom, lon, lat], i) => {
    const t = { tip: [5, 3, 900, 70000, 12, 1e6, 901][i], zoom, bbox: at(zoom, lon, lat), features: i * 1000, head: 100 + i, wayNames: i % 2 ? 0 : 50 * i, big: i === 2 ? 5e9 : 0, chunks: [0, 7, i, 0, 300, 2, 1] };
    if (i % 3 === 1) { t.pieces = [10, 0, 2 ** 40]; t.pieceBoxes = [[0, 200, 255, 255], [1, 2, 3, 4], [85, 85, 170, 170]]; t.pieceAreas = [0, 0, 1]; t.chunks[0] = 10 + 2 ** 40; } else t.chunks[0] = 33;
    t.offset = offset;
    t.bytes = t.head + t.wayNames + t.big + t.chunks.reduce((a, c) => a + c, 0);
    offset += t.bytes;
    return t;
  });
  assert.deepEqual(decodeTiles(encodeTiles(tiles, 7)), tiles);
  assert.throws(() => encodeTiles([{ ...tiles[2], bbox: [-80, 43, -79, 44] }], 7), /isn't its grid's/);
  assert.throws(() => encodeTiles([{ ...tiles[1], offset: 1 }], 7), /aren't the sums/);
});

test("tiles.bin: a sidecar reads the same with it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tilesbin-"));
  try {
    // Two zoom-6 tiles of places, built and themed (goblin-rs themed).
    const records = [[], []];
    for (let i = 0; i < 400; i++) {
      const x = -80 + (i % 20) * 0.15, y = 43 + Math.floor(i / 20) * 0.1;
      records[x < -78.75 ? 0 : 1].push({ t: "n", id: i + 1, tags: { amenity: i % 2 ? "cafe" : "hospital", name: `Place ${i}` }, p: [x, y] });
    }
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    const tiles = records.map((rs, i) => {
      writeFileSync(join(dir, `src/tiles/${i + 1}.json.zst`), zstdCompressSync(JSON.stringify(rs)));
      return { tip: i + 1, zoom: 6, bbox: at(6, -79 + i, 44), features: rs.length };
    });
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
    const root = new URL("..", import.meta.url).pathname;
    const json = join(dir, "json"), bin = join(dir, "bin");
    goblin(["themed", join(dir, "src"), json], { env: { ...process.env, JOBS: "1" } });
    cpSync(json, bin, { recursive: true });
    execFileSync("node", [join(root, "tools/goblin/tilesbin.mjs"), bin], { stdio: "ignore" });
    const index = JSON.parse(readFileSync(join(bin, "index.json")));
    // (And in pieces, #506: each zoom-6 tile its own cell's, none above.)
    assert.deepEqual({ ...index.tiles, pieces: { ...index.tiles.pieces, list: index.tiles.pieces.list.map((e) => e.length) } }, { file: "tiles.bin", count: 2, pieces: { file: "tiles.pieces.bin", zoom: 6, bytes: index.tiles.pieces.bytes, extent: [-84.375, 40.9799, -73.125, 45.08904], list: [1, 3, 3] } });
    // The tools' reading and writing: as it was.
    const read = readIndex(bin);
    assert.deepEqual(read.tiles.map((t) => t.bbox), tiles.map((t) => t.bbox));
    writeIndex(bin, read);
    assert.deepEqual(JSON.parse(readFileSync(join(bin, "index.json"))), index);
    const fetchIn = (out) => async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    for (const bbox of [[-82, 42, -76, 46], [-78.5, 43.5, -78, 44]]) {
      const q = { bbox, filter: (t) => t.amenity === "hospital" };
      const a = await (await openGoblin("base", { fetch: fetchIn(json) })).query(q);
      const b = await (await openGoblin("base", { fetch: fetchIn(bin), tilePieces: false })).query(q);
      const c = await (await openGoblin("base", { fetch: fetchIn(bin) })).query(q);
      assert.ok(ids(a).length > 0);
      assert.deepEqual(ids(b), ids(a));
      assert.deepEqual(ids(c), ids(a));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// (#506) Spots in three zoom-6 cells (two of Toronto's tiles, in one of them), and above.
const piecesTiles = () => {
  const spots = [[0, 0, 0], [9, -79.4, 43.7], [12, -79.38, 43.65], [5, -0.1, 51.5], [9, 151.2, -33.9], [3, -120, 50], [10, -0.12, 51.5]];
  let offset = 0;
  return spots.map(([zoom, lon, lat], i) => {
    const t = { tip: 10 + i, zoom, bbox: at(zoom, lon, lat), features: i, head: 100 + i, wayNames: 0, big: 0, chunks: [33, 7, i, 0, 300, 2, 1] };
    t.offset = offset;
    t.bytes = t.head + t.chunks.reduce((a, c) => a + c, 0);
    offset += t.bytes;
    return t;
  });
};

test("tiles.bin: its pieces, a cell's tiles each, and the tiles above the cells'", () => {
  const tiles = piecesTiles();
  const pieces = piecesOf(tiles);
  assert.deepEqual(pieces.map((p) => p.at), [[0, 3, 5], [1, 2], [4], [6]]);
  for (const p of pieces) {
    const back = decodePiece(encodePiece(tiles, p.at, 7));
    assert.deepEqual(back, p.at.map((i) => ({ ...tiles[i], at: i })));
  }
  // (A cell's tiles apart in the list: not what a build writes.)
  assert.throws(() => piecesOf([tiles[1], tiles[4], tiles[2]]), /aren't side by side/);
});

test("tiles.bin: a piece has its tiles' pack parts' starts, and the next one's (#584)", () => {
  const tiles = piecesTiles(), end = tiles.at(-1).offset + tiles.at(-1).bytes;
  // (Parts every 150 bytes, whatever is there: tiles cut across them.)
  const starts = [];
  for (let at = 0; at < end; at += 150) starts.push(at);
  for (const p of piecesOf(tiles)) {
    const { tiles: back, parts } = decodePiece(encodePiece(tiles, p.at, 7, starts), true);
    assert.deepEqual(back, p.at.map((i) => ({ ...tiles[i], at: i })));
    for (const [i, start] of parts) assert.equal(start, starts[i]);
    const have = new Set(parts.map(([i]) => i));
    for (const i of p.at) {
      const t = tiles[i];
      for (let j = 0; j < starts.length; j++) {
        const meets = starts[j] < t.offset + t.bytes && (j + 1 === starts.length || starts[j + 1] > t.offset);
        if (meets) assert.ok(have.has(j) && (j + 1 === starts.length || have.has(j + 1)), `tile ${i}, part ${j}`);
      }
    }
  }
  // (Without them: as before.)
  assert.deepEqual(decodePiece(encodePiece(tiles, [1, 2], 7)), [1, 2].map((i) => ({ ...tiles[i], at: i })));
});

test("tiles.bin: a box reads only its pieces, the same tiles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tilepieces-"));
  try {
    const tiles = piecesTiles();
    writeIndex(dir, { format: "goblin-14", source: { guid: "g" }, tiles }, { binary: true });
    const asked = [];
    const fetch = async (url, opts) => {
      const file = url.slice("base/".length).split("?")[0];
      const all = readFileSync(join(dir, file));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      asked.push(m ? `${file} ${m[2] - m[1] + 1}` : file);
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const whole = await openGoblin("base", { fetch, tilePieces: false });
    asked.length = 0;
    const g = await openGoblin("base", { fetch });
    assert.deepEqual(asked, ["index.json"]); // (no tiles.bin)
    assert.equal(g.info.tileCount, 7);
    assert.equal(g.info.size, whole.info.size);
    assert.deepEqual(g.extent, whole.extent);
    const list = JSON.parse(readFileSync(join(dir, "index.json"))).tiles.pieces.list.map((e) => e.at(-1));
    const toronto = [-79.5, 43.6, -79.3, 43.8];
    assert.deepEqual(await g.tilesFor(toronto), await whole.tilesFor(toronto));
    assert.deepEqual((await g.tilesFor(toronto)).map((t) => t.tip), [10, 11, 12]);
    // Toronto's: the first piece and its cell's, side by side, in one read; then none.
    assert.deepEqual(asked.slice(1), [`tiles.pieces.bin ${list[0] + list[1]}`]);
    assert.equal(await g.tileBytes(toronto), await whole.tileBytes(toronto));
    assert.equal(asked.length, 2);
    // The world's: the rest, in one read.
    assert.deepEqual(await g.tilesFor([-180, -85, 180, 85]), await whole.tilesFor([-180, -85, 180, 85]));
    assert.deepEqual(asked.slice(2), [`tiles.pieces.bin ${list[2] + list[3]}`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tiles.bin: versions 3 to 5; 1, 2 (builds before 2026-12-23) and 6, refused (#785)", () => {
  const tiles = piecesTiles();
  let offset = 0;
  for (const t of tiles) { t.offset = offset; t.bytes = t.head + t.chunks.reduce((a, c) => a + c, 0); offset += t.bytes; }
  const now = encodeTiles(tiles, 7);
  assert.equal(now[0], 5);
  const pieces = tiles.reduce((n, t) => n + (t.pieces?.length || 0), 0), end = now.length - 5 * pieces;
  // (4, before goblin-17: the same but for its poi pieces' areas, a byte after each box, #1390: each its own.)
  const four = Uint8Array.from([...now.slice(0, end), ...now.slice(end).filter((_, i) => i % 5 < 4)]);
  four[0] = 4;
  assert.deepEqual(decodeTiles(four), decodeTiles(now).map(({ pieceAreas, ...t }) => t));
  assert.deepEqual(decodeTiles(now).map((t) => pieceBits(t)), decodeTiles(four).map((t) => pieceBits(t)));
  // (3, goblin-14's: the same but for its poi pieces' boxes, #1364.)
  const three = now.slice(0, end);
  three[0] = 3;
  assert.deepEqual(decodeTiles(three), decodeTiles(now).map(({ pieceBoxes, pieceAreas, ...t }) => t));
  for (const v of [1, 2, 6]) {
    const b = Uint8Array.from(now);
    b[0] = v;
    assert.throws(() => decodeTiles(b), new RegExp(`version ${v}: this reads 3 to 5 only`));
  }
});
