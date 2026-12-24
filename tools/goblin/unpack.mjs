// A goblin build's compressed piece, decompressed in Node (#845): zstd frames (goblin-rs's
// now) or gzip (older builds', and the .gz files beside them). The page's is js/goblin/unpack.js.
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { zstdFrames, dictionaryOf } from "../../js/goblin/frames.js";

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
