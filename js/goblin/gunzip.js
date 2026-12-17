// Gunzipping the packs' pieces: libdeflate in wasm (js/goblin/gzipdec.wasm, built by
// tools/gzip/build.sh), 3–4× faster than the browser's DecompressionStream for small
// pieces, whose every call costs about 50 µs to set up (#344). The stream where the
// wasm can't be had (or a piece isn't one gzip member of the size it says).

// (From js/core/ too, where the build puts the bundles.)
const WASM = new URL("../goblin/gzipdec.wasm", import.meta.url);

const stream = async (bytes) => new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

/** The decoder, from the wasm's bytes: gunzip(bytes) gives them decompressed, or null. */
export async function gzipDecoder(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm);
  const z = instance.exports;
  return (bytes) => {
    if (bytes.length < 18) return null;
    // (Its size, from the trailer: modulo 4 GB, which a piece never is.)
    const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    const at = z.room(bytes.length + size);
    if (!at) return null;
    new Uint8Array(z.memory.buffer).set(bytes, at);
    const n = z.gunzip(at + bytes.length, size, at, bytes.length);
    return n === size ? new Uint8Array(z.memory.buffer).slice(at + bytes.length, at + bytes.length + n) : null;
  };
}

let decoder = null;
const load = async () => {
  // (In Node, the tests and tools: from the file.)
  const fs = WASM.protocol === "file:" && globalThis.process?.getBuiltinModule?.("node:fs");
  const wasm = fs ? fs.readFileSync(WASM) : await (await fetch(WASM)).arrayBuffer();
  return gzipDecoder(wasm);
};

/** `bytes` (one gzip member) gunzipped. */
export async function gunzipBytes(bytes) {
  const d = await (decoder ||= load().catch(() => null));
  return d?.(bytes) ?? stream(bytes);
}
