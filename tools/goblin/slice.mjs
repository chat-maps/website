// A compact GOB of the tiles under some boxes, from the planet GOB, by range requests:
//   node tools/goblin/slice.mjs OUT.gob w,s,e,n ...
// Compact: the catalog keeps every tile, but those outside the boxes have size 0, and
// only the boxes' tiles follow (what goblin-rs reads). GOB: the planet's, or $GOB_URL.
import { open } from "node:fs/promises";
import { openGob, DEFAULT_GOB_URL } from "../../js/gob/index.js";
import { parseHeader, catalogSize } from "../../js/gob/archive.js";
import { crc32c } from "../../js/gob/bytes.js";

const [out, ...boxes] = process.argv.slice(2);
if (!out || !boxes.length) throw new Error("usage: slice.mjs OUT.gob w,s,e,n ...");
const URL = process.env.GOB_URL || DEFAULT_GOB_URL;

async function range(offset, length) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(URL, { headers: { range: `bytes=${offset}-${offset + length - 1}` } });
      if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length !== length) throw new Error(`${b.length} bytes, not ${length}`);
      return b;
    } catch (err) {
      if (attempt === 5) throw new Error(`${URL} at ${offset}: ${err.message}`);
      await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
    }
  }
}

const gob = await openGob({ read: range });
const keep = new Set();
for (const bx of boxes) {
  const b = bx.split(",").map(Number);
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v))) throw new Error(`not a box: ${bx}`);
  for (const t of gob.tilesFor(b)) if (t.bytes > 0) keep.add(t.tip);
}
const h = parseHeader(await range(0, 64));
const cs = catalogSize(h);
const head = await range(0, cs + h.metadataChunkSize);
const cat = Buffer.from(head.subarray(0, cs));
const order = [];
for (let i = 0; i < h.tileCount; i++) {
  const tip = cat.readUInt32LE(64 + 8 * i);
  if (keep.has(tip)) order.push(tip);
  else cat.writeUInt32LE(0, 64 + 8 * i + 4);
}
cat.writeUInt32LE(crc32c(new Uint8Array(cat.subarray(0, 64 + 8 * h.tileCount))) >>> 0, 64 + 8 * h.tileCount);

// The tiles, 6 at a time, written in catalog order.
const f = await open(out, "w");
let pos = cs + h.metadataChunkSize;
await f.write(cat, 0, cat.length, 0);
await f.write(head, cs, h.metadataChunkSize, cs);
const at = new Map();
for (const tip of order) at.set(tip, pos), (pos += gob.catalog.tiles.get(tip).size);
let next = 0, done = 0, bytes = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < order.length) {
    const tip = order[next++];
    const e = gob.catalog.tiles.get(tip);
    const b = await range(e.offset, e.size);
    await f.write(b, 0, b.length, at.get(tip));
    bytes += b.length;
    if (++done % 500 === 0) console.log(`${done}/${order.length} tiles, ${(bytes / 1e6).toFixed(0)} MB`);
  }
}));
await f.close();
console.log(`${out}: ${order.length} of ${h.tileCount} tiles, ${(pos / 1e6).toFixed(1)} MB; GOB ${gob.info.guid} of ${new Date(gob.info.timestamp).toISOString()}`);
