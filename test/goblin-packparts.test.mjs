// A goblin pack in small parts (#339), listed by their starts alone (js/goblin/parts.js):
// the tiles', the head columns' and the by-kind copy's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { partsOf, writtenParts, partAt } from "../js/goblin/parts.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { openGoblin } from "../js/goblin/index.js";
import { BIG, decodeBlock } from "../js/goblin/columns.js";
import { goblin } from "./goblin.helper.mjs";
import { unpackSync } from "../tools/goblin/unpack.mjs";

const fetchIn = (out) => async (url, opts) => {
  const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
  const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
  return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
};

// Four zoom-6 tiles of places, roads and buildings, in DIR/src (a sidecar).
function fixture(dir) {
  // Four zoom-6 tiles of places, roads and buildings.
  const tiles = [];
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  for (let k = 0; k < 4; k++) {
    const [col, row] = [17 + (k % 2), 23 + (k >> 1)];
    const [w, s, e, n] = boxOf(6, col, row);
    const rs = [];
    for (let i = 0; i < 300; i++) {
      const x = w + ((i % 20) + 0.5) * (e - w) / 20, y = s + (Math.floor(i / 20) + 0.5) * (n - s) / 15, id = k * 1000 + i + 1;
      rs.push(i % 3 === 2
        ? { t: "w", id, tags: { building: "yes", name: `B ${id}` }, g: { type: "Polygon", coordinates: [[[x, y], [x + 0.001, y], [x + 0.001, y + 0.001], [x, y]]] } }
        : { t: "n", id, tags: { amenity: i % 3 ? "cafe" : "hospital", name: `Place ${id}` }, p: [x, y] });
    }
    writeFileSync(join(dir, `src/tiles/${k + 1}.json.gz`), gzipSync(JSON.stringify(rs)));
    tiles.push({ tip: k + 1, zoom: 6, bbox: [w, s, e, n], features: rs.length });
  }
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
}

test("pack parts: written as their starts, read back", () => {
  const parts = [0, 10, 25, 26].map((start, i) => ({ file: `kinds.${i}.pack`, start }));
  assert.deepEqual(writtenParts(parts, "kinds"), [0, 10, 25, 26]);
  assert.deepEqual(partsOf([0, 10, 25, 26], "kinds"), parts);
  const moved = parts.map((p) => ({ ...p, file: `../x/${p.file}` }));
  assert.equal(writtenParts(moved, "kinds"), moved);
  assert.deepEqual([0, 9, 10, 24, 25, 26, 1e9].map((at) => partAt(parts, at).start), [0, 0, 10, 10, 25, 26, 26]);
});

test("pack parts: a sidecar in small parts reads as one in a single pack", async () => {
  const dir = mkdtempSync(join(tmpdir(), "packparts-"));
  try {
    fixture(dir);
    const root = new URL("..", import.meta.url).pathname;
    const build = (out, partMax) => {
      const env = { ...process.env, JOBS: "1", PART_MAX: String(partMax), TALLIES: `${out}.tallies.bin` };
      goblin(["themed", join(dir, "src"), out], { env });
      goblin(["columns", out, out], { env, stdio: "ignore" });
      goblin(["kinds", join(dir, "src"), out], { env: { ...env, BLOCK_KB: "2", CELL_MAX: "2000" }, stdio: "ignore" });
      execFileSync("node", [join(root, "tools/goblin/tilesbin.mjs"), out], { stdio: "ignore" });
    };
    const small = join(dir, "small"), one = join(dir, "one");
    build(small, 3000);
    build(one, 1e9);
    const index = JSON.parse(readFileSync(join(small, "index.json")));
    // (Their starts in a file of their own, and in the tiles' pieces: #584.)
    const starts = JSON.parse(readFileSync(join(small, index.parts.file)));
    assert.ok(starts.length >= 4 && starts.every((p) => typeof p === "number"), JSON.stringify(starts));
    assert.deepEqual(index.parts, { file: "tiles.parts.json", count: starts.length });
    assert.equal(index.tiles.pieces.parts, starts.length);
    const kinds = JSON.parse(readFileSync(join(small, "kinds.json")));
    assert.ok(kinds.parts.length > 1 && kinds.parts.every((p) => typeof p === "number"));
    assert.ok(index.columns.pieces.columns.parts.every((p) => typeof p === "number"));
    assert.equal(JSON.parse(readFileSync(join(one, "index.json"))).pack, "tiles.pack");
    // Each key's entries' counts (#523), apart: a line a key's line, a count an entry; a
    // tile's amenity counts: 100 each of cafés, hospitals and buildings (none).
    // (In binary, #551; a block a gzip member, so a pack's whole is one block after another.)
    assert.equal(JSON.parse(readFileSync(join(one, "index.json"))).columns.binary, 1);
    // (With its heads' tallies, TALLIES, #585: true's and null's counts are exact.)
    assert.equal(JSON.parse(readFileSync(join(one, "index.json"))).columns.exact, 1);
    const linesOf = (pack) => decodeBlock(unpackSync(readFileSync(join(one, pack))), true);
    const lines = linesOf("columns.0.pack"), countLines = linesOf("counts.0.pack");
    assert.equal(JSON.parse(readFileSync(join(one, "index.json"))).columns.pieces.counts.root[0][0], countLines[0][0]);
    const countOf = new Map(countLines.map((l) => [`${l[0]}|${l[1]}`, l[2]]));
    const plain = lines.filter((l) => l[0] !== BIG);
    assert.equal(countLines.length, plain.length);
    for (const [k, tile, entries] of plain) assert.equal(countOf.get(`${k}|${tile}`)?.length, entries.length, k);
    const amenity = lines.find((l) => l[0] === "amenity");
    const counts = countOf.get(`amenity|${amenity[1]}`);
    assert.deepEqual(Object.fromEntries(amenity[2].map((e, i) => [e[0], counts[i]])), { cafe: 100, hospital: 100, null: 100 });
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const bbox = boxOf(5, 8, 11).map((v, i) => v + (i < 2 ? -1 : 1));
    // The page's counts (the SQL page's pois, with a limit): each tile's, as written, in parts too.
    for (const out of [one, small]) {
      const tiles = await (await openGoblin("base", { fetch: fetchIn(out) })).counts({ key: "amenity", bbox });
      assert.equal(tiles.length, 4);
      assert.ok(tiles.every((t) => t.exact));
      for (const t of tiles) assert.deepEqual(Object.fromEntries(t.entries.map((e, i) => [e[0], t.counts[i]])), { cafe: 100, hospital: 100, null: 100 });
    }
    for (const [opts, filter] of [[{ kinds: 0 }, (t) => t.amenity === "hospital"], [{ columns: 0, kinds: Infinity }, (t) => t.amenity === "cafe"], [{ columns: Infinity, kinds: Infinity }, (t) => t.building === "yes"]]) {
      const a = await (await openGoblin("base", { fetch: fetchIn(one), ...opts })).query({ bbox, filter });
      const b = await (await openGoblin("base", { fetch: fetchIn(small), ...opts })).query({ bbox, filter });
      assert.ok(ids(a).length > 0);
      assert.deepEqual(ids(b), ids(a));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pack parts: a tile cut across parts (#534) reads as it would whole, in the page and in goblin-rs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "packcut-"));
  try {
    fixture(dir);
    const root = new URL("..", import.meta.url).pathname;
    const env = { ...process.env, JOBS: "1", PART_MAX: "1e9" };
    const one = join(dir, "one"), cut = join(dir, "cut");
    goblin(["themed", join(dir, "src"), one], { env });
    // The same pack cut every 777 bytes, whatever is there: mid-tile, mid-piece.
    mkdirSync(cut);
    const index = JSON.parse(readFileSync(join(one, "index.json")));
    const whole = readFileSync(join(one, index.pack));
    const starts = [];
    for (let at = 0; at < whole.length; at += 777) { writeFileSync(join(cut, `tiles.${starts.length}.pack`), whole.subarray(at, at + 777)); starts.push(at); }
    const { pack, ...rest } = index;
    writeFileSync(join(cut, "index.json"), JSON.stringify({ ...rest, parts: starts }));
    assert.ok(index.tiles.some((t) => starts.some((s) => s > t.offset && s < t.offset + t.bytes)));
    for (const out of [one, cut]) {
      goblin(["columns", out, out], { env, stdio: "ignore" });
      goblin(["kinds", join(dir, "src"), out], { env: { ...env, BLOCK_KB: "2", CELL_MAX: "2000" }, stdio: "ignore" });
      goblin(["names", out, join(out, "names")], { stdio: "ignore" });
      goblin(["hashes", out, join(out, "names"), join(out, "hashes")], { stdio: "ignore" });
    }
    // (No TALLIES, #585: its counts as before, not exact.)
    assert.equal(JSON.parse(readFileSync(join(one, "index.json"))).columns.exact, undefined);
    // goblin-rs: the same head columns, by-kind copy, name index and pieces' hashes.
    const same = (f) => assert.ok(readFileSync(join(one, f)).equals(readFileSync(join(cut, f))), f);
    for (const f of ["columns.0.pack", "counts.0.pack", "kinds.0.pack", "kinds.json", "names/index.json", "names/names.bin", "hashes/kinds.bin", "hashes/names/names.bin"]) same(f);
    assert.equal(unpackSync(readFileSync(join(cut, "hashes/tiles.tsv.zst"))).toString(), unpackSync(readFileSync(join(one, "hashes/tiles.tsv.zst"))).toString());
    // The page: the same features, by the tiles, the head columns and the by-kind copy.
    for (const out of [one, cut]) execFileSync("node", [join(root, "tools/goblin/tilesbin.mjs"), out], { stdio: "ignore" });
    // (#584: the parts' starts then in tiles.parts.json and the tiles' pieces, not index.json:
    // goblin-rs reads them there, to the same name index and hashes.)
    assert.deepEqual(JSON.parse(readFileSync(join(cut, "index.json"))).parts, { file: "tiles.parts.json", count: starts.length });
    goblin(["names", cut, join(cut, "names-bin")], { stdio: "ignore" });
    goblin(["hashes", cut, join(cut, "names-bin"), join(cut, "hashes-bin")], { stdio: "ignore" });
    for (const f of ["index.json", "names.bin"]) assert.ok(readFileSync(join(cut, "names", f)).equals(readFileSync(join(cut, "names-bin", f))), f);
    assert.equal(unpackSync(readFileSync(join(cut, "hashes-bin/tiles.tsv.zst"))).toString(), unpackSync(readFileSync(join(one, "hashes/tiles.tsv.zst"))).toString());
    const ids = (fc) => fc.features.map((f) => f.id).sort();
    const bbox = boxOf(5, 8, 11).map((v, i) => v + (i < 2 ? -1 : 1));
    for (const [opts, filter] of [[{ kinds: 0 }, (t) => t.amenity === "hospital"], [{ columns: 0, kinds: Infinity }, (t) => t.amenity === "cafe"], [{ columns: Infinity, kinds: Infinity }, (t) => t.building === "yes"], [{ tilePieces: false, kinds: Infinity }, (t) => t.building === "yes"]]) {
      const a = await (await openGoblin("base", { fetch: fetchIn(one), ...opts })).query({ bbox, filter });
      const asked = [], fetch = (url, o) => (asked.push(url), fetchIn(cut)(url, o));
      const b = await (await openGoblin("base", { fetch, ...opts })).query({ bbox, filter });
      assert.ok(ids(a).length > 0);
      assert.deepEqual(ids(b), ids(a));
      // (A visit by the pieces reads its parts' starts there: not tiles.parts.json.)
      assert.equal(asked.filter((u) => u.includes("tiles.parts.json")).length, opts.tilePieces === false ? 1 : 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
