import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile } from "../js/goblin/codec.js";
import { onCells } from "./goblin.helper.mjs";

const recs = [
  { t: "w", id: 1, tags: { building: "yes", "building:levels": "3" }, p: [-80.5, 43.4] },
  { t: "w", id: 2, tags: { building: "yes", "building:levels": "4" }, p: [-80.5, 43.41] },
  { t: "n", id: 3, tags: { "addr:housenumber": "12", "addr:street": "King" }, p: [-80.51, 43.41] },
  // Like numbers, but not written the one way: strings still. (And the biggest, and one too big.)
  { t: "n", id: 4, tags: { "addr:housenumber": "007", ref: "-3", ele: "1.5", unit: "12A", x: "0", y: "999999999999999", z: "1000000000000000" }, p: [-80.52, 43.41] },
];
// A tile's strings and its count of tag sets (or key sets): its first byte, then the
// strings' count and each its length and bytes, then the sets' count.
function headOf(bytes) {
  let p = 1;
  const uv = () => { let v = 0, s = 1, c; do { c = bytes[p++]; v += (c & 127) * s; s *= 128; } while (c & 128); return v; };
  const strings = [];
  for (let n = uv(); n--;) { const k = uv(); strings.push(Buffer.from(bytes.subarray(p, p + k)).toString()); p += k; }
  return { strings, sets: uv() };
}
const stringsOf = (bytes) => headOf(bytes).strings;

test("codec: whole numbers kept as numbers, and read back as the same strings", async () => {
  const want = await Promise.all(recs.map(onCells));
  for (const keysets of [false, true]) {
    const bytes = encodeTile(recs, { keysets });
    const back = decodeTile(bytes);
    assert.deepEqual(back, want);
    assert.deepEqual(back.map((r) => Object.keys(r.tags)), recs.map((r) => Object.keys(r.tags))); // (in their order)
    for (const r of back) for (const v of Object.values(r.tags)) assert.equal(typeof v, "string");
    // Not in the strings: "3", "4", "12", "0", "999999999999999"; the rest are.
    assert.deepEqual(stringsOf(bytes).filter((s) => /^[0-9.A-]+$/.test(s)).sort(), ["-3", "007", "1.5", "1000000000000000", "12A"]);
  }
  // building:levels=3 and =4: one tag set (and so three, not four).
  const plain = encodeTile(recs);
  assert.equal(headOf(plain).sets, 3);
  // Both from one pass, as each on its own (goblin-rs's bytes: goblin-grid.test.mjs).
  const both = encodeTile(recs, { both: true });
  assert.deepEqual(both.plain, plain);
  assert.deepEqual(both.keysets, encodeTile(recs, { keysets: true }));
});

test("codec: a tag set takes in a key's numbers as one", async () => {
  const houses = Array.from({ length: 20 }, (_, i) => ({ t: "w", id: i + 1, tags: { building: "house", "building:levels": String(i % 4 + 1) }, p: [-80.5, (4340000 + i * 10) / 1e5] }));
  const plain = encodeTile(houses);
  assert.deepEqual(decodeTile(plain), await Promise.all(houses.map(onCells)));
  // One string per key and "house"; one tag set.
  assert.deepEqual(stringsOf(plain).sort(), ["building", "building:levels", "house"]);
  assert.equal(headOf(plain).sets, 1);
});

