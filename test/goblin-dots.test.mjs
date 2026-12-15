import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, codeArea } from "../js/goblin/codec.js";
import { measure } from "../js/core/measure.js";
import { layerSummary } from "../js/core/layerbar.js";

// Issue #234: woods, wetlands and streams drawn from the tiles from 14, a dot before.
const recs = [
  { t: "w", id: 101, tags: { natural: "wood", name: "Big Wood" }, p: [-80.5, 43.5], b: [-80.51, 43.49, -80.49, 43.51], tl: true, wz: 14, ca: 300 },
  { t: "r", id: 102, tags: { type: "multipolygon", natural: "wetland" }, p: [-80.4, 43.4], b: [-80.41, 43.39, -80.39, 43.41], tl: true, m: [["w", 9, "outer"]], wz: 14, ca: 0 },
  { t: "w", id: 103, tags: { waterway: "stream", name: "Laurel Creek" }, p: [-80.53, 43.47], b: [-80.54, 43.46, -80.52, 43.48], tl: true, wz: 14, cl: 180 },
  { t: "w", id: 104, tags: { waterway: "stream" }, p: [-80.53, 43.46], b: [-80.54, 43.45, -80.52, 43.47], tl: true, wz: 14 },
  // A lake, as version 7 has it.
  { t: "w", id: 105, tags: { natural: "water" }, p: [-80.52, 43.48], b: [-80.53, 43.47, -80.51, 43.49], tl: true, wz: 9, ca: 290 },
  { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
];

test("codec version 8: a dot until 14, with its area or length's code, back", () => {
  assert.deepEqual(decodeTile(encodeTile(recs, 8), 8), recs);
  assert.deepEqual(decodeTile(encodeTile(recs, 8, { keysets: true }), 8), recs);
  // Version 7 can't say zoom 14 or a length: it says so, rather than garble them.
  assert.throws(() => encodeTile(recs, 7), /version 8/);
  // Lakes alone still read back the same in version 8.
  const lakes = recs.slice(4);
  assert.deepEqual(decodeTile(encodeTile(lakes, 8), 8), lakes);
});

test("a stream as a dot keeps its length; a wood its area, as an area", () => {
  const f = (id, props) => ({ type: "Feature", properties: { "@type": "way", "@id": id, name: `n${id}`, ...props }, geometry: { type: "Point", coordinates: [-80.5, 43.5] } });
  const fc = measure({ type: "FeatureCollection", features: [f(1, { "@length": codeArea(180), "@wz": 14 }), f(2, { "@area": codeArea(300), "@wz": 14 })] });
  assert.equal(fc.features[0].properties._length, codeArea(180));
  assert.equal(fc.features[0].properties._area, undefined);
  assert.equal(fc.features[1].properties._area, codeArea(300));
  const s = layerSummary(fc);
  assert.equal(s.length, codeArea(180));
  assert.equal(s.area, codeArea(300));
});
