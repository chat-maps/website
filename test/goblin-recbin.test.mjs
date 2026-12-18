// A sidecar tile's records in binary (tools/goblin/recbin.mjs): they read back as JSON gave them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeRecords, decodeRecords } from "../tools/goblin/recbin.mjs";

const records = [
  { t: "n", id: 1, tags: Object.fromEntries([["name", "Café ✓ 𝄞"], ["__proto__", "x"]]), p: [-80.52, 43.46], pt: 7 },
  { t: "n", id: 2, tags: {}, p: [-80.5212345, 43.4612345] }, // 1e-7
  { t: "n", id: 3, tags: {}, p: [0.1 + 0.2, -1e-9] }, // doubles
  { t: "w", id: 2 ** 40, tags: { highway: "residential" }, tl: true, wz: 12, b: [-80.6, 43.4, -80.5, 43.5],
    g: { type: "LineString", coordinates: [[-80.6, 43.4], [-80.55, 43.45], [-80.5, 43.5]] }, sq: [0, 1, [3, -2, 0]] },
  { t: "r", id: 99, tags: { type: "multipolygon" }, tl: "blob", ca: 0, cl: 3,
    m: [["w", 5, "outer"], ["n", null, ""], ["r", 0, "sub"]],
    g: { type: "MultiPolygon", coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.3, 0.2], [0.2, 0.3], [0.2, 0.2]]], [[[5, 5], [6, 5], [5, 6], [5, 5]]]] },
    o: { type: "Point", coordinates: [0.5, 0.5] } },
  { t: "r", id: 100, tags: {}, g: { type: "GeometryCollection", geometries: [
    { type: "MultiPoint", coordinates: [[1, 2], [3, 4]] },
    { type: "MultiLineString", coordinates: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]] },
    { type: "Polygon", coordinates: [[[0, 0], [1e-5, 0], [0, 1e-5], [0, 0]]] },
    { type: "GeometryCollection", geometries: [] },
  ] } },
];

test("recbin: records read back as JSON gives them", () => {
  const bytes = encodeRecords(records);
  const back = decodeRecords(bytes);
  assert.deepEqual(back, JSON.parse(JSON.stringify(records)));
  assert.ok(Object.hasOwn(back[0].tags, "__proto__"));
  assert.equal(back[2].p[0], 0.1 + 0.2);
});

test("recbin: none, and what isn't one", () => {
  assert.deepEqual(decodeRecords(encodeRecords([])), []);
  assert.throws(() => decodeRecords(new TextEncoder().encode("[]")), /not a records file/);
  const bytes = encodeRecords(records);
  assert.throws(() => decodeRecords(new Uint8Array([...bytes, 0])), /more after/);
});
