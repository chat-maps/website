import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile } from "../js/goblin/codec.js";

const recs = [
  { t: "w", id: 1, tags: { building: "yes", "building:levels": "3" }, p: [-80.5, 43.4] },
  { t: "w", id: 2, tags: { building: "yes", "building:levels": "4" }, p: [-80.5, 43.41] },
  { t: "n", id: 3, tags: { "addr:housenumber": "12", "addr:street": "King" }, p: [-80.51, 43.41] },
  // Like numbers, but not written the one way: strings still. (And the biggest, and one too big.)
  { t: "n", id: 4, tags: { "addr:housenumber": "007", ref: "-3", ele: "1.5", unit: "12A", x: "0", y: "999999999999999", z: "1000000000000000" }, p: [-80.52, 43.41] },
];
const hex = (b) => Buffer.from(b).toString("hex");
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

test("codec version 8: whole numbers kept as numbers, and read back as the same strings", () => {
  for (const keysets of [false, true]) {
    const bytes = encodeTile(recs, 8, { keysets });
    const back = decodeTile(bytes, 8);
    assert.deepEqual(back, recs);
    assert.deepEqual(back.map((r) => Object.keys(r.tags)), recs.map((r) => Object.keys(r.tags))); // (in their order)
    for (const r of back) for (const v of Object.values(r.tags)) assert.equal(typeof v, "string");
    // Not in the strings: "3", "4", "12", "0", "999999999999999"; the rest are.
    assert.deepEqual(stringsOf(bytes).filter((s) => /^[0-9.A-]+$/.test(s)).sort(), ["-3", "007", "1.5", "1000000000000000", "12A"]);
    assert.ok(bytes.length < encodeTile(recs, 7, { keysets }).length);
  }
  // building:levels=3 and =4: one tag set (and so three, where version 7 has four).
  const plain = encodeTile(recs, 8);
  assert.deepEqual([headOf(plain).sets, headOf(encodeTile(recs, 7)).sets], [3, 4]);
  // Both from one pass, as each on its own; tools/goblin-rs/src/codec.rs's test has the same bytes.
  const both = encodeTile(recs, 8, { both: true });
  assert.deepEqual(both.plain, plain);
  assert.deepEqual(both.keysets, encodeTile(recs, 8, { keysets: true }));
  assert.equal(hex(both.plain), "0211086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020002030004060703070709090b0b0d0d000e000f11040404040c110000000001010000020206020000010203040c00ffff99a6eaafe301cfaaeb03a0f2880200e807e70700e70700");
  assert.equal(hex(both.keysets), "0311086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d6265720b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e69740331324101780179017a103130303030303030303030303030303003020002020304070307090b0d0e0f0404040414110000000001010000020206020000010202070209190a0c10141801ffffb3ccd4dfc60320cfaaeb03a0f2880200e807e70700e70700");
});

test("codec version 8: a tag set takes in a key's numbers as one", () => {
  const houses = Array.from({ length: 20 }, (_, i) => ({ t: "w", id: i + 1, tags: { building: "house", "building:levels": String(i % 4 + 1) }, p: [-80.5, (4340000 + i * 10) / 1e5] }));
  const plain = encodeTile(houses, 8);
  assert.deepEqual(decodeTile(plain, 8), houses);
  // One string per key and "house"; one tag set.
  assert.deepEqual(stringsOf(plain).sort(), ["building", "building:levels", "house"]);
  assert.equal(headOf(plain).sets, 1);
  assert.ok(plain.length < encodeTile(houses, 7).length);
});

test("codec version 7's bytes are as they were", () => {
  // (encodeTile(recs, 7) before version 8 was added)
  const before = {
    plain: "0216086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d626572013301340231320b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e6974033132410178013001790f393939393939393939393939393939017a1031303030303030303030303030303030040200010204020001020502030607080703090a0b0c0d0e0f10111213141504040404001100000000010100000202060200010203cfaaeb03a0f2880200e807e70700e70700",
    keysets: "0316086275696c64696e67037965730f6275696c64696e673a6c6576656c7310616464723a686f7573656e756d626572013301340231320b616464723a737472656574044b696e670330303703726566022d3303656c6503312e3504756e6974033132410178013001790f393939393939393939393939393939017a10313030303030303030303030303030300302000202030707030a0c0e101214040404040d1100000000010100000202060200000102010401050608090b0d0f111315cfaaeb03a0f2880200e807e70700e70700",
  };
  for (const keysets of [false, true]) {
    const want = before[keysets ? "keysets" : "plain"];
    assert.equal(hex(encodeTile(recs, 7, { keysets })), want);
    assert.deepEqual(decodeTile(Uint8Array.from(Buffer.from(want, "hex")), 7), recs);
  }
});
