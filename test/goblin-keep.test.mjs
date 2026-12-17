// decodeTile's keep (#344): only the records kept, the others' shapes read past, and the
// ones kept just as a whole decode has them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, METRES } from "../js/goblin/codec.js";
import { fitRing } from "../tools/goblin/square.mjs";

const sq = (x, y, d) => [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]];
// A house, square (as tools/goblin/square.mjs fits it): its ring and its numbers.
const house = (lon0, lat0, deg) => {
  const kx = METRES * Math.cos((lat0 * Math.PI) / 180), t = (deg * Math.PI) / 180;
  return fitRing([[0, 0], [10, 0], [10, 6], [0, 6], [0, 0]].map(([x, y]) => [lon0 + (x * Math.cos(t) - y * Math.sin(t)) / kx, lat0 + (x * Math.sin(t) + y * Math.cos(t)) / METRES]));
};
const even = (v) => Math.round(v * 5e4) / 5e4; // (on the even 1e-5 grid: coarse lines, even points)
const recs = [];
for (let i = 0; i < 60; i++) {
  const x = -80.5 + i * 0.001, y = 43.4 + (i % 7) * 0.001, id = 100 + i * 3 + Math.floor(i / 9); // (of every kind, odd and even ids)
  const kind = i % 9;
  if (kind === 0) recs.push({ t: "n", id, tags: { amenity: i % 4 ? "cafe" : "hospital", name: `N ${i}` }, p: [x, y] });
  if (kind === 1) recs.push({ t: "w", id, tags: { highway: "residential", name: `Road ${i}`, lanes: String(i % 3 + 1) }, g: { type: "LineString", coordinates: [[x, y], [x + 0.0013, y + 0.0007], [x + 0.002, y - 0.0004]] } });
  if (kind === 2) recs.push({ t: "w", id, tags: { building: "yes", "building:levels": String(i % 5 + 1) }, g: { type: "Polygon", coordinates: sq(x, y, 0.0002) } });
  if (kind === 3) recs.push({ t: "w", id, tags: { leisure: "park" }, g: { type: "Polygon", coordinates: [[[x, y], [x + 0.003, y + 0.0001], [x + 0.0021, y + 0.0032], [x, y]]] } });
  if (kind === 4) recs.push({ t: "r", id, tags: { type: "multipolygon", natural: "wood" }, g: { type: "MultiPolygon", coordinates: [[[[x, y], [x + 0.004, y], [x + 0.004, y + 0.004], [x, y]], [[x + 0.001, y + 0.001], [x + 0.002, y + 0.001], [x + 0.002, y + 0.002], [x + 0.001, y + 0.001]]], [[[x + 0.01, y], [x + 0.011, y], [x + 0.011, y + 0.001], [x + 0.01, y]]]] }, m: [["w", id + 1, "outer"], ["w", id + 2, "inner"]] });
  if (kind === 5) recs.push({ t: "n", id, tags: { "addr:housenumber": String(i), "addr:street": "King" }, p: [x, y] });
  if (kind === 6) { const f = house(x, y, i * 7); recs.push({ t: "w", id, tags: { building: "house" }, g: { type: "Polygon", coordinates: [f.ring] }, sq: [f.sq] }); }
  if (kind === 7) recs.push({ t: "w", id, tags: { highway: "footway" }, g: { type: "LineString", coordinates: [[even(x), even(y)], [even(x + 0.001), even(y + 0.0004)], [even(x + 0.0017), even(y)]] } });
  if (kind === 8) recs.push({ t: "w", id, tags: { natural: "water", name: `Lake ${i}` }, tl: true, wz: 6 + (i % 9), g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y]]] }, o: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x, y + 0.002], [x, y]]] } });
}
const keeps = [
  ["hospitals", (t) => t.amenity === "hospital"],
  ["odd ids", (t, type, id) => id % 2 === 1],
  ["every third id", (t, type, id) => id % 3 === 0],
  ["ways", (t, type) => type === "w"],
  ["every other id", (t, type, id) => id % 2 === 0],
  ["two lanes or woods", (t) => t.lanes === "2" || t.natural === "wood"],
  ["all", () => true],
  ["none", () => false],
];

test("decodeTile keep: the records kept, as decoded whole", () => {
  // (And with every point on the even grid, as the first byte can say.)
  const evenRecs = recs.map((r) => (r.p ? { ...r, p: r.p.map(even) } : r));
  for (const [keysets, rs] of [[false, recs], [true, recs], [false, evenRecs]]) {
    const bytes = encodeTile(rs, 8, { keysets });
    const all = decodeTile(bytes, 8);
    assert.equal(all.length, rs.length);
    for (const [name, keep] of keeps) {
      const want = all.filter((r) => keep(r.tags, r.t, r.id));
      assert.deepEqual(decodeTile(bytes, 8, keep), want, `${name} (keysets ${keysets})`);
    }
  }
  // (An older version: filtered after.)
  const v1 = encodeTile(recs.filter((r) => r.p), 1);
  assert.deepEqual(decodeTile(v1, 1, keeps[0][1]), decodeTile(v1, 1).filter((r) => keeps[0][1](r.tags, r.t, r.id)));
});
