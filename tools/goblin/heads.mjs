// Adds heads.pack to a packed goblin sidecar (#285): every tile's head and way names
// back to back, in the index's order, so a box's heads are a few reads, not one a tile
// (js/goblin/index.js loadHeads). The heads are copied out of the packs: no rebuild.
//   node tools/goblin/heads.mjs SIDECAR OUTDIR
// SIDECAR: a directory (the pipeline's themed/), or a sidecar's address
// (https://files.furfle.com/site/goblin/NAME). OUTDIR gets heads.N.pack and an
// index.json listing them. From an address, the new index's tile parts point at its
// packs, so OUTDIR uploads as a new name without the packs again (tools/goblin/upload.mjs).
import { mkdir, open, readFile, writeFile } from "node:fs/promises";

// Parts of at most this many bytes, as the packs' (the upload proxy takes ~100 MB).
const PART_MAX = +(process.env.PART_MAX || 90e6);
const AT_ONCE = 64; // ranges read at once, from an address

const [src, out] = process.argv.slice(2);
if (!src || !out) throw new Error("usage: heads.mjs SIDECAR OUTDIR");
const remote = /^https?:/.test(src);
const index = JSON.parse(remote ? await (await fetch(`${src}/index.json`)).text() : await readFile(`${src}/index.json`, "utf8"));
if (!index.parts?.length && !index.pack) throw new Error("not a packed sidecar (no parts)");
const parts = index.parts || [{ file: index.pack, start: 0 }];

// The bytes at [start, start + length) of the whole pack (no tile spans two parts).
const files = new Map();
async function bytesAt(start, length) {
  let part = parts[0];
  for (const p of parts) if (p.start <= start) part = p;
  const at = start - part.start;
  if (remote) {
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(`${src}/${part.file}?r=${at}-${length}`, { headers: { Range: `bytes=${at}-${at + length - 1}` } }).catch((e) => ({ ok: false, status: e.message }));
      if (r.status === 206) return new Uint8Array(await r.arrayBuffer());
      if (attempt === 5) throw new Error(`${part.file} ${at}+${length}: HTTP ${r.status}`);
      await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
    }
  }
  if (!files.has(part.file)) files.set(part.file, await open(`${src}/${part.file}`));
  const buf = Buffer.alloc(length);
  await files.get(part.file).read(buf, 0, length, at);
  return buf;
}

await mkdir(out, { recursive: true });
const heads = [{ file: "heads.0.pack", start: 0 }];
let fh = await open(`${out}/heads.0.pack`, "w");
let offset = 0;
// Read ahead, written in order.
const tiles = index.tiles;
const pending = new Map();
let next = 0;
const want = (i) => { const t = tiles[i]; pending.set(i, bytesAt(t.offset, t.head + (t.wayNames || 0))); };
for (; next < Math.min(AT_ONCE, tiles.length); next++) want(next);
for (let i = 0; i < tiles.length; i++) {
  const bytes = await pending.get(i);
  pending.delete(i);
  if (next < tiles.length) want(next++);
  if (offset > heads.at(-1).start && offset + bytes.length - heads.at(-1).start > PART_MAX) {
    await fh.close();
    heads.push({ file: `heads.${heads.length}.pack`, start: offset });
    fh = await open(`${out}/${heads.at(-1).file}`, "w");
  }
  await fh.write(bytes);
  offset += bytes.length;
  if ((i + 1) % 5000 === 0) console.log(`${i + 1}/${tiles.length} tiles, ${(offset / 1e6).toFixed(0)} MB`);
}
await fh.close();
for (const f of files.values()) await f.close();

const outIndex = { ...index, heads: { parts: heads, bytes: offset } };
// From an address: the tiles stay where they are.
if (remote) outIndex.parts = parts.map((p) => ({ ...p, file: /^https?:/.test(p.file) ? p.file : `${src}/${p.file}` }));
await writeFile(`${out}/index.json`, JSON.stringify(outIndex));
console.log(`heads.pack: ${(offset / 1e6).toFixed(1)} MB in ${heads.length} parts, for ${tiles.length} tiles, in ${out}`);
