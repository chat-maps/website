import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, codeArea } from "../js/goblin/codec.js";
import { onCells } from "./goblin.helper.mjs";
import { measure } from "../js/map/core/measure.js";
import { layerSummary } from "../js/map/core/layerbar.js";

// Issue #234: woods, wetlands and streams drawn from the tiles from 14, a dot before.
const recs = [
  { t: "w", id: 101, tags: { natural: "wood", name: "Big Wood" }, p: [-80.5, 43.5], b: [-80.51, 43.49, -80.49, 43.51], tl: true, wz: 14, ca: 300 },
  { t: "r", id: 102, tags: { type: "multipolygon", natural: "wetland" }, p: [-80.4, 43.4], b: [-80.41, 43.39, -80.39, 43.41], tl: true, m: [["w", 9, "outer"]], wz: 14, ca: 0 },
  { t: "w", id: 103, tags: { waterway: "stream", name: "Laurel Creek" }, p: [-80.53, 43.47], b: [-80.54, 43.46, -80.52, 43.48], tl: true, wz: 14, cl: 180 },
  { t: "w", id: 104, tags: { waterway: "stream" }, p: [-80.53, 43.46], b: [-80.54, 43.45, -80.52, 43.47], tl: true, wz: 14 },
  // A lake.
  { t: "w", id: 105, tags: { natural: "water" }, p: [-80.52, 43.48], b: [-80.53, 43.47, -80.51, 43.49], tl: true, wz: 9, ca: 290 },
  { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
];

test("codec: a dot until 14, with its area or length's code, back", async () => {
  const want = await Promise.all(recs.map(onCells));
  assert.deepEqual(decodeTile(encodeTile(recs)), want);
  // Lakes alone too.
  assert.deepEqual(decodeTile(encodeTile(recs.slice(4))), want.slice(4));
});

