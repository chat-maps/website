// A goblin build's packed pieces in Node (#845): zstd, as goblin-rs's pack.rs. packSync for the
// small files the tools write (#1190); unpackSync reads zstd frames, or gzip (older builds',
// and the .gz files beside them, until #1190 drops them). The page's is js/goblin/unpack.js.
import { gunzipSync, zstdCompressSync, zstdDecompressSync, constants } from "node:zlib";
import { readFileSync } from "node:fs";
import { zstdFrames, dictionaryOf } from "../../js/goblin/frames.js";

/** A small file read whole on a visit (tiles.bin and its pieces, the by-kind copy's root and
 *  pieces), packed: zstd at level 19, as goblin-rs pack.rs pack_small. */
export const packSync = (bytes) => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_contentSizeFlag]: 1 } });

/** The dictionaries beside a build's packs (#931), for unpackSync: id -> bytes. */
export function dictsIn(packs) {
  const got = new Map();
  return (id) => { if (!got.has(id)) got.set(id, readFileSync(`${packs}/dicts/${id}.zdict`)); return got.get(id); };
}
const noDictionary = (id) => { throw new Error(`a piece made with dictionary ${id}: whose build?`); };

/** The bytes (a Buffer or Uint8Array), decompressed. dict: dictsIn's, for a pack's. */
export function unpackSync(bytes, dict = noDictionary) {
  const one = (f) => { const id = dictionaryOf(f); return zstdDecompressSync(f, id ? { dictionary: dict(id) } : {}); };
  const zstd = bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
  // (Node's reads one frame: each, #930.)
  if (!zstd) return gunzipSync(bytes);
  const frames = zstdFrames(bytes);
  return frames.length === 1 ? one(bytes) : Buffer.concat(frames.map(one));
}
