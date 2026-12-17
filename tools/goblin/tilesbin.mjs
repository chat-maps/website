// Moves a goblin sidecar's tile list out of its index.json into tiles.bin (#329: the
// planet's index.json is 3.2 MB on the wire, tiles.bin 1.35 MB): the last step of a
// build, before uploading. In place, once the round trip is checked.
//   node tools/goblin/tilesbin.mjs GOBLIN_DIR
import { isDeepStrictEqual } from "node:util";
import { statSync } from "node:fs";
import { readIndex, writeIndex } from "./indexfile.mjs";
import { encodeTiles, decodeTiles } from "../../js/goblin/tilesbin.js";

const [dir] = process.argv.slice(2);
if (!dir) throw new Error("usage: node tools/goblin/tilesbin.mjs GOBLIN_DIR");
const index = readIndex(dir);
const was = statSync(`${dir}/index.json`).size;
// (As they come back: a tile without way names or huge shapes has them as 0.)
const norm = (t) => ({ ...t, wayNames: t.wayNames || 0, big: t.big || 0 });
const themes = index.themes?.length ?? index.tiles[0]?.chunks.length ?? 0;
if (!isDeepStrictEqual(index.tiles.map(norm), decodeTiles(encodeTiles(index.tiles, themes)))) throw new Error("tilesbin: the tiles' round trip differs");
writeIndex(dir, index, { binary: true });
const rest = (i) => JSON.parse(JSON.stringify({ ...i, tiles: null })); // (not readIndex's mark)
const after = readIndex(dir);
if (!isDeepStrictEqual(rest(index), rest(after)) || after.tiles.length !== index.tiles.length) throw new Error("tilesbin: the index's round trip differs");
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
console.log(`${after.tiles.length} tiles: index.json ${mb(was)} -> ${mb(statSync(`${dir}/index.json`).size)}, and tiles.bin ${mb(statSync(`${dir}/tiles.bin`).size)} (gzipped)`);
