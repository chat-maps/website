// A goblin build's compressed pieces, unpacked (#845): zstd frames (goblin-rs's now), or gzip
// (older builds', and files other tools read), told apart by their first bytes. zstd with our
// own decoder (zstd.js, zstddec.wasm, as the name index's), loaded the first time a frame needs
// it: a build that's all gzip never fetches it. gzip with the browser's DecompressionStream.
// zstd's is synchronous and about 6x faster on a pack's blocks: thousands of streams in flight
// at once had cost a planet-wide query seconds, and most of its garbage (#842).
import { zstdDecoder } from "./zstd.js";
import { zstdFrames, dictionaryOf } from "./frames.js";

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

const noDictionary = async (id) => { throw new Error(`goblin: a piece made with dictionary ${id}, which its build doesn't have`); };
// The pieces' dictionaries (#931: goblin-rs dicts.rs), by the id a frame says (its content's,
// so the same for any build), each loaded once.
const dictionaries = new Map();
/** A dictionary, ready for unpack: the decoder's handle to it. read(id): its bytes, from
 *  beside the build's packs. Asked for with a piece's read, both come at once. */
export function loadDictionary(id, read) {
  if (!dictionaries.has(id)) {
    dictionaries.set(id, (async () => {
      const [z, bytes] = await Promise.all([zstd(), read(id)]);
      return z.dictionary(bytes);
    })().catch((err) => { dictionaries.delete(id); throw err; }));
  }
  return dictionaries.get(id);
}

/** A piece's bytes, decompressed: zstd frames' (one after another, #930) or gzip's.
 *  read: loadDictionary's, for a build's that may have been made with one. */
export async function unpack(bytes, read = noDictionary) {
  if (isZstd(bytes)) {
    const z = await zstd(), frames = zstdFrames(bytes);
    const dicts = await Promise.all(frames.map((f) => { const id = dictionaryOf(f); return id ? loadDictionary(id, read) : 0; }));
    if (frames.length === 1) return z.decode(bytes, dicts[0]);
    const parts = frames.map((f, i) => z.decode(f, dicts[i])), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    return out;
  }
  return new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
