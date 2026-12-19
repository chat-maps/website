// A build's hashes (tools/goblin/hashes.mjs, #432): two builds compared piece by piece.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";

const root = new URL("..", import.meta.url).pathname;
// Four zoom-6 tiles of places; `edit`: one place's name in tile 3 changed.
function build(dir, edit) {
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  const tiles = [[16, 22], [17, 22], [16, 23], [17, 23]].map(([col, row], i) => {
    const bbox = boxOf(6, col, row);
    const rs = [];
    for (let j = 0; j < 200; j++) rs.push({ t: "n", id: i * 1000 + j + 1, tags: { amenity: j % 2 ? "cafe" : "hospital", name: `Place ${i} ${j}${edit && i === 2 && j === 7 ? " (new)" : ""}` }, p: [bbox[0] + ((j % 14) + 0.5) * (bbox[2] - bbox[0]) / 14, bbox[1] + (Math.floor(j / 14) + 0.5) * (bbox[3] - bbox[1]) / 15] });
    writeFileSync(join(dir, `src/tiles/${i + 1}.json.gz`), gzipSync(JSON.stringify(rs)));
    return { tip: i + 1, zoom: 6, bbox, features: rs.length };
  });
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
  const packs = join(dir, "themed"), names = join(dir, "names");
  execFileSync("node", [join(root, "tools/goblin/themed.mjs"), join(dir, "src"), packs], { env: { ...process.env, JOBS: "1" } });
  execFileSync("node", [join(root, "tools/goblin/kinds.mjs"), join(dir, "src"), packs], { env: { ...process.env, BLOCK_KB: "2", DIR_KB: "0.3", ROOT: "2", TOP: "2" }, stdio: "ignore" });
  execFileSync("node", [join(root, "tools/goblin/names.mjs"), packs, names], { stdio: "ignore" });
  execFileSync("node", [join(root, "tools/goblin/hashes.mjs"), packs, names, join(dir, "hashes")], { stdio: "ignore" });
  return join(dir, "hashes");
}

test("hashes: every file's, and each tile's pieces, so builds compare piece by piece", () => {
  const dir = mkdtempSync(join(tmpdir(), "hashes-"));
  try {
    const a = build(join(dir, "a"), false), b = build(join(dir, "b"), true);
    // Files: sha256sum's lines, of the packs and the name index.
    const files = readFileSync(join(a, "files.sha256"), "utf8").trim().split("\n").map((l) => l.split("  "));
    assert.ok(files.some(([, f]) => f === "themed/index.json") && files.some(([, f]) => f.startsWith("names/")));
    for (const [h, f] of files) assert.equal(h, createHash("sha256").update(readFileSync(join(dir, "a", f))).digest("hex"), f);
    // Tiles: the edited one's poi and head differ, no other tile's anything.
    const rows = (d) => gunzipSync(readFileSync(join(d, "tiles.tsv.gz"))).toString().trim().split("\n").map((l) => l.split("\t"));
    const [ra, rb] = [rows(a), rows(b)];
    assert.equal(ra.length, 4);
    assert.deepEqual(ra.map((r) => r[0]), ["030220", "030221", "030222", "030223"]);
    const changed = ra.map((r, i) => r.map((h, k) => (h !== rb[i][k] ? k : -1)).filter((k) => k >= 0));
    const tip3 = ra.findIndex((r) => r[2] === "3");
    changed.forEach((ks, i) => (i === tip3 ? assert.ok(ks.length > 0 && ks.length < ra[i].length - 3, `${ks}`) : assert.deepEqual(ks, [], `tile ${ra[i][2]}`)));
    // Names: a hash a block, of each table; some blocks the same, the edited place's not.
    const ni = JSON.parse(readFileSync(join(dir, "a/names/index.json")));
    for (const t of Object.keys(ni.tables)) assert.ok(readFileSync(join(a, "names", `${t}.bin`)).length % 8 === 0);
    const blocks = (d) => { const x = readFileSync(join(d, "names", "names.bin")); return Array.from({ length: x.length / 8 }, (_, i) => x.subarray(i * 8, i * 8 + 8).toString("hex")); };
    const [na, nb] = [blocks(a), blocks(b)];
    assert.ok(na.length > 1);
    assert.ok(na.filter((h) => nb.includes(h)).length > 0 && na.some((h) => !nb.includes(h)));
    // The by-kind copy's blocks.
    assert.ok(readFileSync(join(a, "kinds.bin")).length >= 16);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("names, kinds: a place renamed changes its block and the next or so, not every block after it", () => {
  const dir = mkdtempSync(join(tmpdir(), "nameblocks-"));
  try {
    // One zoom-6 tile of 6000 places; in b, a place in the middle renamed.
    const sets = {};
    for (const edit of [false, true]) {
      const d = join(dir, edit ? "b" : "a");
      mkdirSync(join(d, "src/tiles"), { recursive: true });
      const bbox = boxOf(6, 16, 22), rs = [];
      for (let j = 0; j < 6000; j++) rs.push({ t: "n", id: j + 1, tags: { amenity: "cafe", name: `${edit && j === 3000 ? "Zebra Crossing" : "Place"} ${String(j).padStart(5, "0")} ${"abcdefghij"[j % 10].repeat(1 + (j % 23))}` }, p: [bbox[0] + ((j % 80) + 0.5) * (bbox[2] - bbox[0]) / 80, bbox[1] + (Math.floor(j / 80) + 0.5) * (bbox[3] - bbox[1]) / 80] });
      writeFileSync(join(d, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
      writeFileSync(join(d, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox, features: rs.length }] }));
      execFileSync("node", [join(root, "tools/goblin/themed.mjs"), join(d, "src"), join(d, "themed")], { env: { ...process.env, JOBS: "1" } });
      execFileSync("node", [join(root, "tools/goblin/kinds.mjs"), join(d, "src"), join(d, "themed")], { env: { ...process.env, BLOCK_KB: "2", CELL_BITS: "6" }, stdio: "ignore" }); // (the tile one cell)
      execFileSync("node", [join(root, "tools/goblin/names.mjs"), join(d, "themed"), join(d, "names")], { stdio: "ignore" });
      execFileSync("node", [join(root, "tools/goblin/hashes.mjs"), join(d, "themed"), join(d, "names"), join(d, "hashes")], { stdio: "ignore" });
      const hashes = (f) => { const x = readFileSync(join(d, "hashes", f)); return Array.from({ length: x.length / 8 }, (_, i) => x.subarray(i * 8, i * 8 + 8).toString("hex")); };
      sets[edit] = { names: hashes("names/names.bin"), kinds: hashes("kinds.bin") };
    }
    // (Its old place's block, its new one's, and a neighbour or two of each; the kinds
    // copy's, its block and the next, and its directory's few pieces, by their offsets.)
    for (const [t, most] of [["names", 6], ["kinds", 8]]) {
      const [a, b] = [sets[false][t], sets[true][t]];
      assert.ok(a.length > 30, `${t}: ${a.length} blocks`);
      const gone = a.filter((h) => !b.includes(h)).length;
      assert.ok(gone >= 1 && gone <= most, `${t}: ${gone} of ${a.length} blocks changed`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("names: blocks cut by xxHash32, as published (and as goblin-rs's xxhash-rust)", async () => {
  const { xxh32 } = await import("../js/goblin/names.js");
  const e = new TextEncoder();
  for (const [s, h] of [["", 0x02cc5d05], ["a", 0x550d7456], ["abc", 0x32d153ff], ["Nobody inspects the spammish repetition", 0xe2293b2f]]) assert.equal(xxh32(e.encode(s)), h, s);
});
