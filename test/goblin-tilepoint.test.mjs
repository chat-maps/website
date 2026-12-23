import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile } from "../js/goblin/codec.js";
import { onCells } from "./goblin.helper.mjs";

test("codec: a building found by its point keeps its point and size", async () => {
  const recs = [
    { t: "w", id: 7, tags: { building: "house" }, p: [-80.54096, 43.69624], pt: 5 },
    { t: "w", id: 9, tags: { building: "yes" }, p: [-80.5, 43.5], b: [-80.501, 43.499, -80.499, 43.501] },
    { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
  ];
  const want = await Promise.all(recs.map(onCells));
  assert.deepEqual(decodeTile(encodeTile(recs)), want);
});
