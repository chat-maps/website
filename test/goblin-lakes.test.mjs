import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { encodeTile, decodeTile, areaCode, codeArea } from "../js/goblin/codec.js";
import { openGoblin } from "../js/goblin/index.js";
import { geometryArea, measure } from "../js/core/measure.js";
import { layerSummary } from "../js/core/layerbar.js";

const ring = [[-80.5276, 43.488], [-80.5239, 43.488], [-80.5239, 43.4903], [-80.5276, 43.4903], [-80.5276, 43.488]];
const lakes = [
  // From zoom 9, drawn from the tiles alone: no outline, its area's code.
  { t: "w", id: 39945896, tags: { natural: "water", name: "Four Wells Lake" }, p: [-80.52521, 43.48916], b: [-80.52758, 43.48802, -80.52394, 43.49029], tl: true, wz: 9, ca: 290 },
  // From zoom 12: its outline for before.
  { t: "w", id: 41, tags: { natural: "water" }, p: [-80.5, 43.5], b: [-80.501, 43.499, -80.499, 43.501], tl: true, o: { type: "Polygon", coordinates: [ring] }, wz: 12 },
  { t: "r", id: 7, tags: { type: "multipolygon", natural: "water" }, p: [-80.51, 43.51], b: [-80.52, 43.5, -80.5, 43.52], tl: true, m: [["w", 5, "outer"]], wz: 6, ca: 0 },
  // Not a lake, by ID; a building by its point; a node.
  { t: "w", id: 42, tags: { leisure: "park" }, p: [-80.49, 43.5], b: [-80.491, 43.499, -80.489, 43.501], tl: true },
  { t: "w", id: 43, tags: { building: "house" }, p: [-80.54096, 43.69624], pt: 5 },
  { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.52, 43.46], tl: true },
];

test("codec version 7: a lake's zoom in the tiles and its area's code, back", () => {
  assert.deepEqual(decodeTile(encodeTile(lakes, 7), 7), lakes);
  assert.deepEqual(decodeTile(encodeTile(lakes, 7, { keysets: true }), 7), lakes);
  // A chunk without lakes is as version 6 writes it.
  const others = lakes.slice(3);
  assert.deepEqual(encodeTile(others, 7), encodeTile(others, 6));
  // Version 6 has no such record: it says so, rather than drop them.
  assert.throws(() => encodeTile(lakes, 6), /version 7/);
});

// (tools/goblin-rs/src/codec.rs's test has the same.)
test("a lake's area code: the smallest k with 2^(k/16) at least its square metres", () => {
  const next = (x) => { const b = new Float64Array([x]); new BigUint64Array(b.buffer)[0]++; return b[0]; };
  const s1 = Math.sqrt(Math.sqrt(Math.sqrt(Math.sqrt(2))));
  const cases = [[0, 0], [0.5, 0], [1, 0], [next(1), 1], [s1, 1], [next(s1), 2], [2, 16], [next(2), 17], [1000, 160], [12345.678, 218], [1e6, 319], [8.21e10, 581]];
  for (const [m2, k] of cases) assert.equal(areaCode(m2), k, `${m2}`);
  assert.deepEqual([0, 16, 160, 319].map(codeArea), [1, 2, 1024, 1004120]);
  // Within 4.4% above.
  for (const m2 of [3, 777, 54321, 2.5e9]) { const a = codeArea(areaCode(m2)); assert.ok(a >= m2 * 0.999 && a <= m2 * 1.045, `${m2}: ${a}`); }
  // A lake and a pair of them, with a hole (tools/goblin-rs/src/geometry.rs's test: the same).
  const lake = { type: "Polygon", coordinates: [[[-80.5411, 43.4512], [-80.5302, 43.4498], [-80.5287, 43.4583], [-80.5399, 43.4601], [-80.5411, 43.4512]], [[-80.536, 43.453], [-80.533, 43.453], [-80.533, 43.456], [-80.536, 43.453]]] };
  const two = { type: "MultiPolygon", coordinates: [lake.coordinates, [[[-80.6, 43.6], [-80.59, 43.6], [-80.59, 43.61], [-80.6, 43.6]]]] };
  assert.equal(geometryArea(lake), 841854.8193471681);
  assert.equal(geometryArea(two), 1289513.1804895035);
  assert.deepEqual([areaCode(geometryArea(lake)), areaCode(geometryArea(two))], [315, 325]);
});

test("goblin: a lake drawn from the tiles has its zoom, and its area without a shape", async () => {
  const files = {
    "/index.json": JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 12, bbox: [-81, 43, -80, 44], bytes: 10 }] }),
    "/tiles/1.json.gz": gzipSync(JSON.stringify(lakes)),
  };
  const fetch = async (url) => new Response(files[url.slice("base".length)], { status: files[url.slice("base".length)] ? 200 : 404 });
  const fc = await (await openGoblin("base", { fetch })).query({ bbox: [-81, 43, -80, 44], filter: (t) => t.natural === "water" });
  const byId = Object.fromEntries(fc.features.map((f) => [f.id, f]));
  const four = byId["way/39945896"];
  assert.equal(four.properties["@wz"], 9);
  assert.equal(four.properties["@area"], codeArea(290));
  assert.equal(four.geometry.type, "Point"); // (drawn from the tiles; a dot only before zoom 9: js/main.js)
  assert.equal(four.properties._ov, undefined);
  assert.equal(byId["way/41"].properties["@wz"], 12);
  assert.equal(byId["way/41"].properties._ov, true);
  assert.equal(byId["way/41"].properties["@area"], undefined);
  assert.equal(byId["relation/7"].properties["@area"], 1);
  // Measured: its area from the sidecar; the other's from its outline. Both areas in the layer's panel.
  measure(fc);
  assert.equal(four.properties._area, codeArea(290));
  assert.equal(byId["way/41"].properties._area, geometryArea(byId["way/41"].geometry));
  const s = layerSummary(fc);
  assert.equal(s.items.find((i) => i.name === "Four Wells Lake").area, codeArea(290));
});
