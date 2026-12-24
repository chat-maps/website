// zstd frames back to back (#930: a tile's head is two): each found, and unpack reads them all,
// as one, in the browser's decoder (js/goblin/unpack.js) and Node's (tools/goblin/unpack.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { zstdCompressSync, constants } from "node:zlib";
import { zstdFrames } from "../js/goblin/frames.js";
import { unpack } from "../js/goblin/unpack.js";
import { unpackSync } from "../tools/goblin/unpack.mjs";

const z = (s, opts = {}) => zstdCompressSync(Buffer.from(s), { params: { [constants.ZSTD_c_compressionLevel]: 6, ...opts } });
// (Text, a run of one byte (an RLE block), one past a block's 128 kB, empty; with checksums or not.)
let seed = 3; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const parts = ['{"a":1', "x".repeat(5000), Array.from({ length: 300000 }, () => "abcdefgh"[Math.floor(rnd() * 8)]).join(""), "", '"}'];

test("zstdFrames: each frame of several, back to back; unpack reads them as one", async () => {
  for (const checksum of [0, 1]) {
    const frames = parts.map((p) => z(p, { [constants.ZSTD_c_checksumFlag]: checksum }));
    const all = Buffer.concat(frames);
    const got = zstdFrames(new Uint8Array(all));
    assert.deepEqual(got.map((f) => f.length), frames.map((f) => f.length));
    const want = parts.join("");
    assert.equal(Buffer.from(await unpack(new Uint8Array(all))).toString(), want);
    assert.equal(unpackSync(all).toString(), want);
    // (One frame: as before.)
    assert.equal(Buffer.from(await unpack(new Uint8Array(frames[1]))).toString(), parts[1]);
  }
  assert.throws(() => zstdFrames(new Uint8Array(z("abc").subarray(0, 6))), /cut short/);
});
