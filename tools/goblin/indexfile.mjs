// A goblin sidecar's index.json, its tiles in either form: listed in it, or in tiles.bin
// (js/goblin/tilesbin.js, tools/goblin/tilesbin.mjs). readIndex gives them listed; writeIndex
// writes them back as they were read (tiles.bin again, beside the index written). Its
// parts, read, are [{ file, start }]; written, maybe just their starts (js/goblin/parts.js).
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodeTiles, decodeTiles } from "../../js/goblin/tilesbin.js";
import { partsOf, writtenParts } from "../../js/goblin/parts.js";

const BINARY = Symbol("tiles.bin"); // (an index read with its tiles in tiles.bin: their file's entry)

/** dir's index.json, with its tiles listed. */
export function readIndex(dir) {
  const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  if (index.parts) index.parts = partsOf(index.parts, "tiles");
  if (Array.isArray(index.tiles) || !index.tiles) return index;
  const entry = index.tiles;
  index.tiles = decodeTiles(gunzipSync(readFileSync(`${dir}/${entry.file}`)));
  index[BINARY] = entry;
  return index;
}

/** Writes index (as readIndex gave it, or a new one) into dir: its tiles in tiles.bin if
 *  it was read so, or if `binary`. */
export function writeIndex(dir, index, { binary = !!index[BINARY] } = {}) {
  if (index.parts) index = { ...index, parts: writtenParts(index.parts, "tiles") };
  if (!binary) return writeFileSync(`${dir}/index.json`, JSON.stringify(index));
  const themes = index.themes?.length ?? index.tiles[0]?.chunks.length ?? 0;
  const file = "tiles.bin";
  writeFileSync(`${dir}/${file}`, gzipSync(encodeTiles(index.tiles, themes), { level: 9 }));
  writeFileSync(`${dir}/index.json`, JSON.stringify({ ...index, tiles: { file, count: index.tiles.length } }));
}
