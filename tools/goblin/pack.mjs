// Packs a goblin sidecar's tiles into one file, read by byte range: the index gives
// each tile's offset in tiles.pack (js/goblin/index.js).
//   node tools/goblin/pack.mjs SIDECAR_DIR OUTDIR
import { readFile, writeFile, mkdir, open } from "node:fs/promises";

const [src, out] = process.argv.slice(2);
const index = JSON.parse(await readFile(`${src}/index.json`, "utf8"));
const ext = index.format === "goblin-1" ? "bin.gz" : index.tileExt || "json.gz";
// (A build's zstd tiles are for themed.mjs: browsers read gzip.)
if (ext.endsWith(".zst")) throw new Error(`${src}: tiles are zstd; make goblin-10 with themed.mjs, or goblin-1 with tobin.mjs`);
await mkdir(out, { recursive: true });
const fh = await open(`${out}/tiles.pack`, "w");
let offset = 0;
for (const t of index.tiles) {
  const buf = await readFile(`${src}/tiles/${t.tip}.${ext}`);
  await fh.write(buf);
  Object.assign(t, { offset, bytes: buf.length });
  offset += buf.length;
}
await fh.close();
index.pack = "tiles.pack";
await writeFile(`${out}/index.json`, JSON.stringify(index));
console.log(`${index.tiles.length} tiles, ${(offset / 1e6).toFixed(1)} MB in ${out}/tiles.pack`);
