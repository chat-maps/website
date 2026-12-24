// A goblin build's compressed pieces, unpacked (#845): zstd frames (goblin-rs's now), or gzip
// (older builds', and files other tools read), told apart by their first bytes. zstd with our
// own decoder (zstd.js, zstddec.wasm, as the name index's), loaded the first time a frame needs
// it: a build that's all gzip never fetches it. gzip with the browser's DecompressionStream.
// zstd's is synchronous and about 6x faster on a pack's blocks: thousands of streams in flight
// at once had cost a planet-wide query seconds, and most of its garbage (#842).
import { zstdDecoder } from "./zstd.js";
import { zstdFrames } from "./frames.js";

// (As names.js: "../goblin/", so a worker bundled into js/map/core/ finds it too.)
const ZSTD_WASM = new URL("../goblin/zstddec.wasm", import.meta.url);
const isZstd = (b) => b.length >= 4 && b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd;

// (The wasm by plain fetch, not a query's: it's not the build's, and no budget's. In Node, which
// can't fetch a file: URL, from the file.)
let decoder = null;
function zstd() {
  return (decoder ||= (async () => {
    const fs = ZSTD_WASM.protocol === "file:" ? globalThis.process?.getBuiltinModule?.("node:fs") : null;
    const wasm = fs ? fs.readFileSync(ZSTD_WASM) : await (await fetch(ZSTD_WASM)).arrayBuffer();
    return zstdDecoder(wasm);
  })().catch((err) => { decoder = null; throw err; }));
}

/** A piece's bytes, decompressed: zstd frames' (one after another, #930) or gzip's. */
export async function unpack(bytes) {
  if (isZstd(bytes)) {
    const z = await zstd(), frames = zstdFrames(bytes);
    if (frames.length === 1) return z.decode(bytes);
    const parts = frames.map((f) => z.decode(f)), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    return out;
  }
  return new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
