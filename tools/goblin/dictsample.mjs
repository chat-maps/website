// What the packs' dictionaries (#931, goblin-rs dicts.rs) are trained on: a sample of a
// published planet's pieces, from all over it, each picked as often as its bytes are (so
// where the packs' bytes are: Europe's cities most), read by range (~0.5 GB).
//   node tools/goblin/dictsample.mjs https://files.furfle.com/site/goblin/planet-YYYYMMDD OUT
//   goblin-rs dicts OUT DICTS             (to try: pipeline.sh with DICTS=that folder)
//   node tools/goblin/upload.mjs DICTS dicts-YYYYMMDD   (then pipeline.sh's default)
// Each of OUT's files: [sample (u32), length (u32), zstd frame] after another. Not for each
// build: new dictionaries change every piece's bytes (#432).
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { decodeTiles } from "../../js/goblin/tilesbin.js";
import { THEMES } from "../../js/goblin/themes.js";
import { zstdCompressSync } from "node:zlib";
import { zstdFrames, dictionaryOf } from "../../js/goblin/frames.js";
import { partsOf } from "../../js/goblin/parts.js";
import { unpackSync } from "./unpack.mjs";

const [base, out] = process.argv.slice(2);
if (!out) throw new Error("usage: dictsample.mjs BUILD_URL OUT");
const PIECES = 1300, WINDOWS = 700, WINDOW = 160000; // (a theme's pieces; the copy's reads, and each one's bytes)
const NONE = new Set(["buildings"]); // (no dictionary: dicts.rs)

async function get(file, at, n) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(`${base}/${file}`, at === undefined ? {} : { headers: { Range: `bytes=${at}-${at + n - 1}` } });
      if (r.status !== (at === undefined ? 200 : 206)) throw new Error(`${file}: HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    } catch (err) {
      if (k > 4) throw err;
      await new Promise((go) => setTimeout(go, 500 * 2 ** k));
    }
  }
}
const json = async (file) => JSON.parse(Buffer.from(await get(file)));
const index = await json("index.json");
const [tiles, starts, copy] = await Promise.all([get(index.tiles.file).then((b) => decodeTiles(unpackSync(b))), json(index.parts.file), json("kinds.json")]);
const parts = partsOf(starts.parts || starts, "tiles");

// Every piece of each: where it starts, and its bytes.
const pieces = new Map();
const add = (name, at, n) => { if (n && !NONE.has(name)) { if (!pieces.has(name)) pieces.set(name, []); pieces.get(name).push([at, n]); } };
for (const t of tiles) {
  add("heads", t.offset, t.head);
  let at = t.offset + t.head + t.wayNames;
  t.chunks.forEach((bytes, i) => {
    for (const n of i === 0 && t.pieces ? t.pieces : t.blocks?.[i]?.length ? t.blocks[i].map((b) => b[0]) : [bytes]) { add(THEMES[i], at, n); at += n; }
  });
}
// (The same each run: the generator's seed.)
let seed = 931;
const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const reads = [];
for (const [name, list] of pieces) {
  const all = list.reduce((s, [, n]) => s + n, 0);
  let k = 0, sum = 0, last = -1;
  for (let j = 0; j < PIECES; j++) {
    const x = ((j + random()) * all) / PIECES;
    while (sum + list[k][1] <= x) sum += list[k++][1];
    if (k === last) continue;
    last = k;
    const part = parts.findLast((p) => p.start <= list[k][0]);
    reads.push([name, j, part.file, list[k][0] - part.start, list[k][1]]);
  }
}
for (let j = 0; j < WINDOWS; j++) {
  const i = Math.floor(((j + random()) * (copy.parts.length - 1)) / WINDOWS), bytes = copy.parts[i + 1] - copy.parts[i], n = Math.min(bytes, WINDOW);
  reads.push(["kinds", j, `kinds.${i}.pack`, Math.floor(random() * (bytes - n + 1)), n]);
}

// (A build's with dictionaries: made again without, which is what goblin-rs reads.)
const dicts = new Map(await Promise.all(Object.values(index.dictionaries || {}).map(async (id) => [id, await get(`dicts/${id}.zdict`)])));
const plain = (f) => (dictionaryOf(f) ? zstdCompressSync(unpackSync(f, (id) => dicts.get(id))) : f);
mkdirSync(out, { recursive: true });
const files = new Map([...pieces.keys(), "kinds"].map((name) => [name, createWriteStream(join(out, `${name}.bin`))]));
const put = (name, j, frame) => { const h = Buffer.alloc(8); h.writeUInt32LE(j); h.writeUInt32LE(frame.length, 4); files.get(name).write(Buffer.concat([h, frame])); };
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
// (A window of the copy starts and ends within frames: those whole in it.)
const whole = (bytes) => {
  const b = Buffer.from(bytes), got = [];
  for (let at = b.indexOf(MAGIC); at >= 0;) {
    const next = b.indexOf(MAGIC, at + 4);
    if (next < 0) break;
    try { const [f, ...more] = zstdFrames(b.subarray(at, next)); if (!more.length && f.length === next - at) got.push(f); } catch { /* (not a frame) */ }
    at = next;
  }
  return got;
};
const got = new Array(reads.length);
let next = 0;
await Promise.all(Array.from({ length: 48 }, async () => {
  while (next < reads.length) { const i = next++, [name, , file, at, n] = reads[i], b = await get(file, at, n); got[i] = name === "kinds" ? whole(b) : zstdFrames(b); }
}));
// (In the reads' order, however they came: the same files, so the same dictionaries.)
got.forEach((frames, i) => { for (const f of frames) put(reads[i][0], reads[i][1], plain(f)); });
console.log(`${reads.length} reads, ${(reads.reduce((s, r) => s + r[4], 0) / 1e6).toFixed(0)} MB`);
