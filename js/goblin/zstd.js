// zstd frames decompressed with a dictionary, in the browser (the name index's blocks,
// #334): js/goblin/zstddec.wasm, zstd's own decoder, built by tools/zstd/build.sh.

/** The decoder, from the wasm's bytes: dictionary(bytes) gives a dictionary to decode
 *  with, decode(bytes, dictionary) a frame's bytes, decompressed. */
export async function zstdDecoder(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm);
  const z = instance.exports;
  const put = (bytes, extra = 0) => {
    const at = z.room(bytes.length + extra);
    if (!at) throw new Error("zstd: out of memory");
    new Uint8Array(z.memory.buffer).set(bytes, at);
    return at;
  };
  return {
    dictionary(bytes) {
      const d = z.dictionary(put(bytes), bytes.length);
      if (!d) throw new Error("zstd: not a dictionary");
      return d;
    },
    decode(bytes, dictionary = 0) {
      const size = Number(BigInt.asUintN(64, BigInt(z.size(put(bytes), bytes.length))));
      if (!(size < 2 ** 31)) throw new Error("zstd: not a frame of known size"); // (or not a frame)
      const at = put(bytes, size), n = z.decompress(dictionary, at + bytes.length, size, at, bytes.length);
      if (n !== size) throw new Error("zstd: corrupt frame");
      return new Uint8Array(z.memory.buffer).slice(at + bytes.length, at + bytes.length + n);
    },
  };
}
