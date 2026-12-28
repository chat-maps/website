// A goblin sidecar's index.json, its tiles in either form: listed in it, or in tiles.bin
// (js/goblin/tilesbin.js, tools/goblin/tilesbin.mjs). readIndex gives them listed; writeIndex
// writes them back as they were read (tiles.bin again, beside the index written). Its
// parts, read, are [{ file, start }]; written, maybe just their starts (js/goblin/parts.js).
// With tiles.bin (#584), where the parts are tiles.N.pack: their starts in tiles.parts.json,
// for the tools (index.json's parts { file, count }), and in the tiles' pieces, for a visit.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { encodeTiles, decodeTiles, piecesOf, encodePiece, PIECE_ZOOM } from "../../js/goblin/tilesbin.js";
import { partsOf, writtenParts } from "../../js/goblin/parts.js";
import { packSync, unpackSync } from "./pack.mjs";

const PARTS = "tiles.parts.json"; // (#584)
const BINARY = Symbol("tiles.bin"); // (an index read with its tiles in tiles.bin: their file's entry)

/** dir's index.json, with its tiles listed. */
export function readIndex(dir) {
  const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  if (index.parts?.file) index.parts = JSON.parse(readFileSync(`${dir}/${index.parts.file}`, "utf8"));
  if (index.parts) index.parts = partsOf(index.parts, "tiles");
  if (Array.isArray(index.tiles) || !index.tiles) return index;
  const entry = index.tiles;
  index.tiles = decodeTiles(unpackSync(readFileSync(`${dir}/${entry.file}`)));
  index[BINARY] = entry;
  return index;
}

/** Writes index (as readIndex gave it, or a new one) into dir: its tiles in tiles.bin if
 *  it was read so, or if `binary`. */
export function writeIndex(dir, index, { binary = !!index[BINARY] } = {}) {
  if (index.parts) index = { ...index, parts: writtenParts(index.parts, "tiles") };
  // (Last, and all at once: the name index may be reading it, pipeline.sh.)
  const write = (i) => { writeFileSync(`${dir}/index.json.part`, JSON.stringify(i)); renameSync(`${dir}/index.json.part`, `${dir}/index.json`); };
  if (!binary) return write(index);
  const themes = index.themes?.length ?? index.tiles[0]?.chunks.length ?? 0;
  const file = "tiles.bin";
  writeFileSync(`${dir}/${file}`, packSync(encodeTiles(index.tiles, themes)));
  // (The parts' starts, where their names are tiles.N.pack, into the pieces, #584.)
  const starts = index.parts?.length && index.parts.every((p) => typeof p === "number") ? index.parts : null;
  const pieces = piecesFile(dir, index.tiles, themes, starts);
  if (starts) {
    writeFileSync(`${dir}/${PARTS}`, JSON.stringify(starts));
    index = { ...index, parts: { file: PARTS, count: starts.length } };
  }
  write({ ...index, tiles: { file, count: index.tiles.length, pieces } });
}

/** The tiles in pieces (#506, js/goblin/tilesbin.js), into tiles.pieces.bin: index.json's
 *  `tiles.pieces`, { file, zoom, bytes (the tiles'), extent (theirs), list: each piece's
 *  [col, row, length] (the first's, of the tiles above the zoom, [length]), side by side,
 *  and with the pack's parts' starts in them (#584), parts: how many }. */
function piecesFile(dir, tiles, themes, starts = null) {
  const file = "tiles.pieces.bin";
  const bufs = piecesOf(tiles, PIECE_ZOOM).map((p) => ({ cell: p.cell, buf: packSync(encodePiece(tiles, p.at, themes, starts)) }));
  writeFileSync(`${dir}/${file}`, Buffer.concat(bufs.map((b) => b.buf)));
  const extent = tiles.reduce((a, t) => [Math.min(a[0], t.bbox[0]), Math.min(a[1], t.bbox[1]), Math.max(a[2], t.bbox[2]), Math.max(a[3], t.bbox[3])], [180, 90, -180, -90]);
  return { file, zoom: PIECE_ZOOM, bytes: tiles.reduce((n, t) => n + t.bytes, 0), extent, list: bufs.map((b) => (b.cell ? [...b.cell, b.buf.length] : [b.buf.length])), ...(starts && { parts: starts.length }) };
}
