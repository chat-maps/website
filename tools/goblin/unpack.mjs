// A goblin build's compressed piece, decompressed in Node (#845): zstd frames (goblin-rs's
// now) or gzip (older builds', and the .gz files beside them). The page's is js/goblin/unpack.js.
import { gunzipSync, zstdDecompressSync } from "node:zlib";

/** The bytes (a Buffer or Uint8Array), decompressed. */
export function unpackSync(bytes) {
  const zstd = bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
  return zstd ? zstdDecompressSync(bytes) : gunzipSync(bytes);
}
