// Converts a JSON goblin sidecar (goblin-0) to the binary format (goblin-1, js/goblin/codec.js),
// checking that every tile reads back the same.
//   node tools/goblin/tobin.mjs IN_DIR OUT_DIR
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import { encodeTile, decodeTile } from "../../js/goblin/codec.js";

const [inDir, outDir] = process.argv.slice(2);
await mkdir(`${outDir}/tiles`, { recursive: true });
const index = JSON.parse(await readFile(`${inDir}/index.json`, "utf8"));
let before = 0, after = 0;
for (const t of index.tiles) {
  const records = JSON.parse(gunzipSync(await readFile(`${inDir}/tiles/${t.tip}.json.gz`)));
  const bin = encodeTile(records);
  const back = decodeTile(bin);
  // (Tags come back as strings, as they went in.)
  if (!isDeepStrictEqual(back, records)) {
    const i = back.findIndex((r, k) => !isDeepStrictEqual(r, records[k]));
    throw new Error(`tile ${t.tip}: record ${i} reads back differently:\n${JSON.stringify(records[i]).slice(0, 300)}\n${JSON.stringify(back[i]).slice(0, 300)}`);
  }
  const gz = gzipSync(bin, { level: 9 });
  await writeFile(`${outDir}/tiles/${t.tip}.bin.gz`, gz);
  before += t.bytes; after += gz.length;
  t.bytes = gz.length;
}
await writeFile(`${outDir}/index.json`, JSON.stringify({ ...index, format: "goblin-1" }));
console.log(`${index.tiles.length} tiles: ${(before / 1e6).toFixed(1)} MB as JSON → ${(after / 1e6).toFixed(1)} MB binary (${((100 * after) / before).toFixed(0)}%)`);
