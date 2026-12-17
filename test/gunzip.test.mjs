// Gunzipping the packs' pieces in wasm (js/goblin/gunzip.js, #344): what the
// browser's own gzip gives, and that when the wasm can't read a piece.

import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { gunzipBytes, gzipDecoder } from "../js/goblin/gunzip.js";

// (Bytes that compress some, as tiles do: runs, and noise.)
const sample = (n, seed = 1) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) >>> 0; out[i] = seed % 7 === 0 ? seed >>> 24 : i % 251; }
  return out;
};

test("the wasm decoder gives what was gzipped, small pieces and big", async () => {
  const gunzip = await gzipDecoder(await readFile(new URL("../js/goblin/gzipdec.wasm", import.meta.url)));
  for (const n of [0, 1, 100, 8000, 70000, 3_000_000]) {
    const raw = sample(n, n + 1);
    assert.deepEqual(gunzip(gzipSync(raw, { level: 9 })), raw, `${n} bytes`);
  }
  // (Each piece its own: the last one's bytes aren't left in the next.)
  assert.deepEqual(gunzip(gzipSync(sample(10))), sample(10));
});

test("a piece it can't read: null, so the stream reads it (or says it's corrupt)", async () => {
  const gunzip = await gzipDecoder(await readFile(new URL("../js/goblin/gzipdec.wasm", import.meta.url)));
  const two = Buffer.concat([gzipSync(sample(100, 1)), gzipSync(sample(100, 2))]);
  assert.equal(gunzip(two), null);
  assert.deepEqual(await gunzipBytes(two), new Uint8Array([...sample(100, 1), ...sample(100, 2)]));
  const bad = gzipSync(sample(1000)); bad[bad.length - 9] ^= 0xff; // (its CRC)
  assert.equal(gunzip(bad), null);
  await assert.rejects(gunzipBytes(bad));
  assert.equal(gunzip(new Uint8Array(5)), null);
});

test("gunzipBytes: by the wasm, where it can", async () => {
  const raw = sample(50000);
  assert.deepEqual(await gunzipBytes(gzipSync(raw)), raw);
  // (Not by the stream.)
  const DS = globalThis.DecompressionStream;
  globalThis.DecompressionStream = class { constructor() { throw new Error("the stream"); } };
  try { assert.deepEqual(await gunzipBytes(gzipSync(raw)), raw); } finally { globalThis.DecompressionStream = DS; }
});
