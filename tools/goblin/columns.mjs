// Head columns (#333, js/goblin/columns.js) for a built goblin sidecar, from its heads:
// no rebuild. Writes columns.N.pack and columns.json into OUT and, there, an index.json
// that lists them (the sidecar's own, with "columns" added; its packs stay where they
// are: PACKS, the path from OUT to them, as the index's base sees it).
//   node tools/goblin/columns.mjs SIDECAR_DIR OUT [PACKS]
// With HEADS=DIR, the heads come from DIR/TIP.gz (as stored, e.g. fetched from the
// sidecar's host), and SIDECAR_DIR needs only its index.json.
// The pack: lines [key, tile (its place in index.tiles), entries], sorted by key and
// then tile, in gzip members of about BLOCK_KB (raw, default 64). columns.json: per
// member, its first key and tile and its length (below), and the parts. The tiles' huge shapes (their heads'
// "big") are a column too, BIG, read only for the tiles a query reads.
import { open, readFile, writeFile, mkdir } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { columnsOf, BIG } from "../../js/goblin/columns.js";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { PART_MAX as DEFAULT_PART_MAX, writtenParts } from "../../js/goblin/parts.js";

const [dir, out, packs = ""] = process.argv.slice(2);
const BLOCK = (Number(process.env.BLOCK_KB) || 64) * 1024;
const index = readIndex(dir);
// (Its pack in parts, or one tiles.pack.)
const packed = index.parts || (index.pack && [{ file: index.pack, start: 0 }]);
if (!packed) throw new Error("columns: a packed sidecar only (index.parts or index.pack)");
const HEADS = process.env.HEADS;
const files = HEADS ? [] : await Promise.all(packed.map(async (p) => ({ ...p, fd: await open(`${dir}/${p.file}`) })));
const readAt = async (start, length) => {
  let part = files[0];
  for (const p of files) if (p.start <= start) part = p;
  const buf = Buffer.alloc(length);
  await part.fd.read(buf, 0, length, start - part.start);
  return buf;
};

const byKey = new Map(); // key -> lines, in tile order
for (const [i, t] of index.tiles.entries()) {
  const head = JSON.parse(gunzipSync(HEADS ? await readFile(`${HEADS}/${t.tip}.gz`) : await readAt(t.offset, t.head)).toString());
  // (A tile's huge shapes, js/goblin/index.js bigsOf, as a column of their own: BIG.)
  const cols = columnsOf(head);
  if (head.big?.length) cols.set(BIG, head.big);
  if (i % 5000 === 4999) console.error(`${i + 1}/${index.tiles.length} heads`);
  for (const [k, entries] of cols) {
    let lines = byKey.get(k);
    if (!lines) byKey.set(k, (lines = []));
    lines.push(JSON.stringify([k, i, entries]));
  }
}
const keys = [...byKey.keys()].sort();
const members = [], blocks = [];
let offset = 0, raw = [], rawBytes = 0, first = null;
const flush = () => {
  if (!raw.length) return;
  const gz = gzipSync(raw.join("\n"), { level: 9 });
  members.push(gz);
  blocks.push([first[0], first[1], offset, gz.length]);
  offset += gz.length;
  raw = []; rawBytes = 0; first = null;
};
for (const k of keys) {
  byKey.get(k).forEach((line, n) => {
    if (!first) first = [k, JSON.parse(line)[1]];
    raw.push(line);
    rawBytes += line.length + 1;
    if (rawBytes >= BLOCK) flush();
  });
}
flush();
// In parts of at most PART_MAX bytes, as tools/goblin/themed.mjs's (the upload proxy's
// limit; #339): columns.N.pack, each { file, start } its first byte's offset in the whole
// (written as the starts alone, js/goblin/parts.js).
const PART_MAX = +(process.env.PART_MAX || DEFAULT_PART_MAX);
const parts = [];
let part = [], partBytes = 0;
const writePart = async () => {
  const file = `columns.${parts.length}.pack`;
  parts.push({ file, start: blocks[members.indexOf(part[0])][2] });
  await writeFile(`${out}/${file}`, Buffer.concat(part));
  part = []; partBytes = 0;
};
await mkdir(out, { recursive: true });
for (const m of members) {
  if (part.length && partBytes + m.length > PART_MAX) await writePart();
  part.push(m); partBytes += m.length;
}
if (part.length) await writePart();
// (Small, as read before a query: no offsets, which add up from the lengths, and a
// block's first key only where it isn't the one before's: [key, tile, length] or [tile, length].)
let last = null;
const rows = blocks.map(([k, tile, , length]) => { const row = k === last ? [tile, length] : [k, tile, length]; last = k; return row; });
await writeFile(`${out}/columns.json`, JSON.stringify({ parts: writtenParts(parts, "columns"), blocks: rows }));
const moved = !packs ? {} : index.parts ? { parts: index.parts.map((p) => ({ ...p, file: `${packs}/${p.file}` })) } : { pack: `${packs}/${index.pack}` };
writeIndex(out, { ...index, ...moved, columns: { index: "columns.json" } });
console.log(`${keys.length} keys, ${blocks.length} blocks, ${(offset / 1e6).toFixed(1)} MB (heads ${(index.tiles.reduce((n, t) => n + t.head, 0) / 1e6).toFixed(1)} MB)`);
