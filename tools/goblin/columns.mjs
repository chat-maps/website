// Head columns (#333, js/goblin/columns.js) for a built goblin sidecar, from its heads:
// no rebuild. Writes columns.pack and columns.json into OUT and, there, an index.json
// that lists them (the sidecar's own, with "columns" added; its packs stay where they
// are: PACKS, the path from OUT to them, as the index's base sees it).
//   node tools/goblin/columns.mjs SIDECAR_DIR OUT [PACKS]
// With HEADS=DIR, the heads come from DIR/TIP.gz (as stored, e.g. fetched from the
// sidecar's host), and SIDECAR_DIR needs only its index.json.
// The pack: lines [key, tile (its place in index.tiles), entries], sorted by key and
// then tile, in gzip members of about BLOCK_KB (raw, default 64). columns.json: per
// member, [first key, first tile, offset, length]. The tiles' huge shapes (their heads'
// "big") are a column too, BIG, read only for the tiles a query reads.
import { open, readFile, writeFile, mkdir } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { columnsOf, BIG } from "../../js/goblin/columns.js";

const [dir, out, packs = ""] = process.argv.slice(2);
const BLOCK = (Number(process.env.BLOCK_KB) || 64) * 1024;
const index = JSON.parse(await readFile(`${dir}/index.json`, "utf8"));
if (!index.parts) throw new Error("columns: a packed sidecar only (index.parts)");
const HEADS = process.env.HEADS;
const files = HEADS ? [] : await Promise.all(index.parts.map(async (p) => ({ ...p, fd: await open(`${dir}/${p.file}`) })));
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
await mkdir(out, { recursive: true });
await writeFile(`${out}/columns.pack`, Buffer.concat(members));
await writeFile(`${out}/columns.json`, JSON.stringify({ blocks }));
const moved = packs ? { parts: index.parts.map((p) => ({ ...p, file: `${packs}/${p.file}` })) } : {};
await writeFile(`${out}/index.json`, JSON.stringify({ ...index, ...moved, columns: { index: "columns.json", pack: "columns.pack" } }));
console.log(`${keys.length} keys, ${blocks.length} blocks, ${(offset / 1e6).toFixed(1)} MB (heads ${(index.tiles.reduce((n, t) => n + t.head, 0) / 1e6).toFixed(1)} MB)`);
