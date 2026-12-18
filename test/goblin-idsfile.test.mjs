// Tests for tools/goblin/idsfile.mjs (IDS.bin, as tools/goblin-rs/src/idsbin.rs). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readIds, decodeIds, encodeIds } from "../tools/goblin/idsfile.mjs";

const ids = {
  zoom: 14,
  build: "predicted: GOB x, every tile",
  node: [0, 1, 127, 128, 16383, 16384, 13_000_000_000, 2 ** 53 - 1],
  way: [2],
  relation: [],
  waterFrom: { node: [], way: [[2, 9]], relation: [] },
};

test("IDS.bin reads back as the IDS.json it's from", () => {
  const b = encodeIds(ids);
  assert.equal(b.toString("latin1", 0, 8), "goblids1");
  assert.deepEqual(decodeIds(b), ids);
});

test("IDS.bin's numbers as goblin-rs writes them: 7 bits a byte, low first", () => {
  const b = encodeIds({ zoom: 14, build: "", node: [300, 301], way: [], relation: [], waterFrom: { way: [[5, 11]] } });
  // zoom, build's length, 2 nodes (300: ac 02, then a gap of 1), no ways or relations,
  // no node lakes, 1 way lake (5, zoom 11), no relation lakes.
  assert.deepEqual([...b.subarray(8)], [14, 0, 2, 0xac, 0x02, 1, 0, 0, 0, 1, 5, 11, 0]);
});

test("readIds reads IDS.bin and IDS.json alike", async () => {
  const dir = await mkdtemp(join(tmpdir(), "idsfile-"));
  try {
    await writeFile(join(dir, "ids.bin"), encodeIds(ids));
    await writeFile(join(dir, "ids.json"), JSON.stringify(ids));
    assert.deepEqual(await readIds(join(dir, "ids.bin")), ids);
    assert.deepEqual(await readIds(join(dir, "ids.json")), ids);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("IDS.bin cut short, with more after it, or out of order, is refused", () => {
  const b = encodeIds(ids);
  assert.throws(() => decodeIds(b.subarray(0, b.length - 1)), /cut short/);
  assert.throws(() => decodeIds(Buffer.concat([b, Buffer.from([0])])), /more after/);
  assert.throws(() => decodeIds(Buffer.from("goblids2")), /not IDS.bin/);
  assert.throws(() => encodeIds({ ...ids, way: [3, 2] }), /out of order/);
  assert.throws(() => encodeIds({ ...ids, way: [3, 3] }), /out of order/);
});
