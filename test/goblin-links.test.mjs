// Parents and junctions (codec version 10, #646): goblin-rs's bytes (codec.rs
// links_as_the_js, the same records) and read back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile } from "../js/goblin/codec.js";

const line = { type: "LineString", coordinates: [[-80.52, 43.47], [-80.51, 43.47], [-80.5, 43.48]] };
const records = [
  { t: "w", id: 8112706, tags: { highway: "tertiary" }, g: line, pa: [6910483, 13657767], j: [[0, 3734406049], [2, 12304932212]] },
  { t: "w", id: 8112707, tags: { highway: "service" }, g: line, j: [[0, 12304932212], [1, 1129336642]] },
  { t: "n", id: 9407970235, tags: { highway: "bus_stop" }, p: [-80.52, 43.47], pa: [6910483] },
];
const HEX = "0a0407686967687761790874657274696172790773657276696365086275735f73746f700301000201000301000403030a03000200041a002521210084a9de0702f6ee918c460001020000011a011abff4d607f0d19204e80700e807e8079f1fcf0fe80700e807e80702a6c8cb06a8d2b7060200c28eb4e91b02a6e7beed3f0002000001e3b8f0a15301a7d2b706";
const hex = (b) => Buffer.from(b).toString("hex");

test("goblin links: parents and junctions as goblin-rs writes them, and read back", () => {
  assert.equal(hex(encodeTile(records, 10)), HEX);
  const back = decodeTile(Buffer.from(HEX, "hex"), 10);
  assert.deepEqual(back.map((r) => [r.t, r.id, r.pa, r.j]), records.map((r) => [r.t, r.id, r.pa, r.j]));
  // (Read past when not kept: the next record's still right.)
  const kept = decodeTile(Buffer.from(HEX, "hex"), 10, (tags) => tags.highway !== "tertiary");
  assert.deepEqual(kept.map((r) => [r.id, r.pa, r.j]), [[8112707, undefined, [[0, 12304932212], [1, 1129336642]]], [9407970235, [6910483], undefined]]);
  // Without any: version 9's bytes still.
  const plain = records.map(({ pa, j, ...r }) => r);
  assert.equal(hex(encodeTile(plain, 10)), hex(encodeTile(plain, 9)));
});
