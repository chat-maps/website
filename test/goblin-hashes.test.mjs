// A build's hashes (goblin-rs hashes, #432): two builds compared piece by piece.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { boxOf } from "../js/goblin/tilesbin.js";
import { goblin } from "./goblin.helper.mjs";
import { namesRows } from "./namesrows.helper.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { unpackSync } from "../tools/goblin/pack.mjs";

// Four zoom-6 tiles of places; `edit`: one place's name in tile 3 changed.
function build(dir, edit) {
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  const tiles = [[16, 22], [17, 22], [16, 23], [17, 23]].map(([col, row], i) => {
    const bbox = boxOf(6, col, row);
    const rs = [];
    for (let j = 0; j < 200; j++) rs.push({ t: "n", id: i * 1000 + j + 1, tags: { amenity: j % 2 ? "cafe" : "hospital", name: `Place ${i} ${j}${edit && i === 2 && j === 7 ? " (new)" : ""}` }, p: [bbox[0] + ((j % 14) + 0.5) * (bbox[2] - bbox[0]) / 14, bbox[1] + (Math.floor(j / 14) + 0.5) * (bbox[3] - bbox[1]) / 15] });
    // (Buildings: a theme in blocks, #746.)
    for (let j = 0; j < 150; j++) {
      const x = bbox[0] + ((j % 12) + 0.3) * (bbox[2] - bbox[0]) / 12, y = bbox[1] + (Math.floor(j / 12) + 0.3) * (bbox[3] - bbox[1]) / 13, d = (bbox[2] - bbox[0]) / 40;
      rs.push({ t: "w", id: 900000 + i * 1000 + j, tags: { building: "yes" }, g: { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } });
    }
    writeFileSync(join(dir, `src/tiles/${i + 1}.json.zst`), zstdCompressSync(JSON.stringify(rs)));
    return { tip: i + 1, zoom: 6, bbox, features: rs.length };
  });
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles }));
  const packs = join(dir, "themed"), names = join(dir, "names");
  // (Small blocks of themes, #746: tiles.bin's version 2, as the pipeline writes it.)
  goblin(["themed", join(dir, "src"), packs], { env: { ...process.env, JOBS: "1", BLOCK: "100" } });
  goblin(["kinds", join(dir, "src"), packs], { env: { ...process.env, BLOCK_KB: "2", DIR_KB: "0.3", ROOT: "2", TOP: "2" }, stdio: "ignore" });
  goblin(["names", packs, names], { stdio: "ignore" });
  execFileSync("node", [fileURLToPath(new URL("../tools/goblin/tilesbin.mjs", import.meta.url)), packs], { stdio: "ignore" });
  assert.equal(unpackSync(readFileSync(join(packs, "tiles.bin")))[0], 4, "tiles.bin (version 4, the one there is)");
  goblin(["hashes", packs, names, join(dir, "hashes")], { stdio: "ignore" });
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
    const rows = (d) => unpackSync(readFileSync(join(d, "tiles.tsv.zst"))).toString().trim().split("\n").map((l) => l.split("\t"));
    const [ra, rb] = [rows(a), rows(b)];
    assert.equal(ra.length, 4);
    assert.deepEqual(ra.map((r) => r[0]), ["020110", "020111", "020112", "020113"]);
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

// (names-11, #1331: the name index's blocks say where each feature's block is in the packs,
// so a change there moves the rows after it: of the names, their rows are what's counted.)
test("names, kinds: a place renamed changes its rows and the kinds' block and the next or so, not every one after it", () => {
  const dir = mkdtempSync(join(tmpdir(), "nameblocks-"));
  try {
    // One zoom-6 tile of 6000 places; in b, a place in the middle renamed.
    const sets = {};
    for (const edit of [false, true]) {
      const d = join(dir, edit ? "b" : "a");
      mkdirSync(join(d, "src/tiles"), { recursive: true });
      const bbox = boxOf(6, 16, 22), rs = [];
      for (let j = 0; j < 6000; j++) rs.push({ t: "n", id: j + 1, tags: { amenity: "cafe", name: `${edit && j === 3000 ? "Zebra Crossing" : "Place"} ${String(j).padStart(5, "0")} ${"abcdefghij"[j % 10].repeat(1 + (j % 23))}` }, p: [bbox[0] + ((j % 80) + 0.5) * (bbox[2] - bbox[0]) / 80, bbox[1] + (Math.floor(j / 80) + 0.5) * (bbox[3] - bbox[1]) / 80] });
      writeFileSync(join(d, "src/tiles/1.json.zst"), zstdCompressSync(JSON.stringify(rs)));
      writeFileSync(join(d, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox, features: rs.length }] }));
      goblin(["themed", join(d, "src"), join(d, "themed")], { env: { ...process.env, JOBS: "1" } });
      goblin(["kinds", join(d, "src"), join(d, "themed")], { env: { ...process.env, BLOCK_KB: "2", CELL_BITS: "6" }, stdio: "ignore" }); // (the tile one cell)
      goblin(["names", join(d, "themed"), join(d, "names")], { stdio: "ignore" });
      goblin(["hashes", join(d, "themed"), join(d, "names"), join(d, "hashes")], { stdio: "ignore" });
      const hashes = (f) => { const x = readFileSync(join(d, "hashes", f)); return Array.from({ length: x.length / 8 }, (_, i) => x.subarray(i * 8, i * 8 + 8).toString("hex")); };
      sets[edit] = { names: namesRows(join(d, "names")), kinds: hashes("kinds.bin") };
    }
    // (Its rows under its old name's words and its new one's; the kinds copy's, its block and
    // the next, and its directory's few pieces, by their offsets.)
    for (const [t, most, least] of [["names", 6, 30], ["kinds", 8, 30]]) {
      const [a, b] = [sets[false][t], sets[true][t]];
      assert.ok(a.length > least, `${t}: ${a.length}`);
      const gone = a.filter((h) => !b.includes(h)).length;
      assert.ok(gone >= 1 && gone <= most, `${t}: ${gone} of ${a.length} changed`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
