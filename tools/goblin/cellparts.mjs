// A goblin pack's parts cut at the quadtree's cells, not every PART_MAX bytes (#432): a
// cell's tiles (side by side: themed writes them in the quadtree's order) are a part of
// their own if they fit in PART_MAX, else its own tile is one, and each of its four cells
// is cut the same way. So a tile that grows changes its own part, not every part after it
// (as cut by size, one byte more moved every later part's start), and two builds' parts
// can be compared, uploaded, by what's in them. The pack's bytes stay where they are in
// the whole (its tiles' offsets): only its files and index.json's `parts` change.
// In place, a part at a time (the old ones deleted as they're read): the disk it needs is
// a part's. Then index.json says `cut: "cells"`.
//   node tools/goblin/cellparts.mjs GOBLIN_DIR   [PART_MAX]
import { openSync, readSync, writeSync, closeSync, unlinkSync, renameSync, existsSync } from "node:fs";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { partsOf, cellCuts, PART_MAX as DEFAULT_PART_MAX } from "../../js/goblin/parts.js";
import { quadkey } from "../../js/goblin/tilesbin.js";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: node tools/goblin/cellparts.mjs GOBLIN_DIR");
const PART_MAX = +(process.env.PART_MAX || DEFAULT_PART_MAX);
const index = readIndex(dir);
const tiles = index.tiles;
const keys = tiles.map(quadkey);
for (let i = 1; i < tiles.length; i++) {
  if (keys[i - 1] >= keys[i]) throw new Error(`cellparts: ${dir}: its tiles aren't in the quadtree's order (tile ${tiles[i].tip}): convert it again (goblin-rs themed)`);
  if (tiles[i].offset !== tiles[i - 1].offset + tiles[i - 1].bytes) throw new Error(`cellparts: ${dir}: its tiles aren't side by side in the pack`);
}

const cuts = tiles.length ? cellCuts(tiles.map((t) => t.bytes), keys, PART_MAX) : [];
const old = index.parts ? partsOf(index.parts, "tiles") : index.pack ? [{ file: index.pack, start: 0 }] : [];
const start = tiles[0]?.offset ?? 0;
const parts = cuts.map(([a], i) => ({ file: `tiles.${i}.pack`, start: tiles[a].offset - start + (old[0]?.start ?? 0) }));
// The bytes, old part by old part into the new ones (as .new till all are written).
const buf = Buffer.alloc(1 << 22);
let o = 0, at = 0; // (the old part being read, and where in the whole)
let fd = old.length ? openSync(`${dir}/${old[0].file}`, "r") : null;
const end = (i) => (i + 1 < old.length ? old[i + 1].start : Infinity);
const total = tiles.length ? tiles.at(-1).offset + tiles.at(-1).bytes : 0;
parts.forEach((p, i) => {
  const to = i + 1 < parts.length ? parts[i + 1].start : total;
  const out = openSync(`${dir}/${p.file}.new`, "w");
  while (at < to) {
    while (at >= end(o)) { closeSync(fd); unlinkSync(`${dir}/${old[o].file}`); fd = openSync(`${dir}/${old[++o].file}`, "r"); }
    const n = readSync(fd, buf, 0, Math.min(buf.length, to - at, end(o) - at), at - old[o].start);
    if (n <= 0) throw new Error(`cellparts: ${old[o].file}: shorter than its tiles`);
    writeSync(out, buf, 0, n);
    at += n;
  }
  closeSync(out);
});
if (fd !== null) closeSync(fd);
for (let i = o; i < old.length; i++) if (existsSync(`${dir}/${old[i].file}`)) unlinkSync(`${dir}/${old[i].file}`);
for (const p of parts) renameSync(`${dir}/${p.file}.new`, `${dir}/${p.file}`);
const { pack, ...rest } = index;
writeIndex(dir, { ...rest, parts, cut: "cells" });
const sizes = cuts.map(([a, b]) => tiles.slice(a, b).reduce((n, t) => n + t.bytes, 0)).sort((x, y) => x - y);
console.log(`cellparts: ${old.length} parts -> ${parts.length} (median ${(sizes[sizes.length >> 1] / 1e6).toFixed(2)} MB, the biggest ${((sizes.at(-1) || 0) / 1e6).toFixed(2)} MB)`);
