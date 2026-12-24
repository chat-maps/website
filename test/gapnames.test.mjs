import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/map/core/gobworker.js: 600 named trails, each read in two
// pieces that don't meet, and a footway of the same name between them (as
// Utah's ski runs: 1,582 names with loose ends, issue #282).
const N = 600;
const way = (id, name, highway, coordinates) => ({ type: "Feature", properties: { "@type": "way", "@id": id, highway, name }, geometry: { type: "LineString", coordinates } });
const x = (i) => (i % 30) * 0.05, y = (i) => Math.floor(i / 30) * 0.05;
const asked = [];
globalThis.Worker = class {
  postMessage(m) {
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { guid: "build1" } });
    if (m.op === "tileCount") return reply({ result: 4 });
    if (m.op !== "query") return reply({ error: { name: "Error", message: m.op } });
    const [kind, names] = m.q.filter;
    if (kind === "layer") return reply({ result: { type: "FeatureCollection", features: [...Array(N).keys()].flatMap((i) => [way(2 * i + 1, `Run ${i}`, "path", [[x(i), y(i)], [x(i) + 0.001, y(i)]]), way(2 * i + 2, `Run ${i}`, "path", [[x(i) + 0.002, y(i)], [x(i) + 0.003, y(i)]])]) } });
    asked.push(...names);
    const fillers = names.map((name) => { const i = Number(name.split(" ")[1]); return way(10000 + i, name, "footway", [[x(i) + 0.001, y(i)], [x(i) + 0.002, y(i)]]); });
    reply({ result: { type: "FeatureCollection", features: fillers.filter((f) => m.q.boxes.some((b) => f.geometry.coordinates.some(([a, c]) => a >= b[0] && a <= b[2] && c >= b[1] && c <= b[3]))) } });
  }
};

test("every named line's gaps are looked for, not the first 500 names' only (#282)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const r = await fetchLayer({ id: "L1", label: "trails", tags: { highway: "path" }, types: "w" }, [-0.1, -0.1, 1.6, 1.1]);
  assert.equal(new Set(asked).size, N);
  assert.equal(r.geojson.features.filter((f) => f.properties.highway === "footway").length, N, "every gap filled");
});

test("gaps are looked for in the roads, and the theme most of the layer's own lines are in (#983)", async () => {
  const { gapThemes } = await import("../js/map/core/data.js");
  const { THEMES, PIECE } = await import("../js/goblin/themes.js");
  const line = (tags) => ({ properties: { "@type": "way", name: "A", ...tags }, geometry: { type: "LineString", coordinates: [] } });
  const bits = (...fs) => gapThemes(fs, new Map([["A", new Set()]]));
  const roads = 1 << THEMES.indexOf("roads");
  assert.equal(bits(line({ highway: "cycleway" })), roads);
  assert.equal(bits(line({ highway: "cycleway" }), line({ highway: "path" }), line({ cycleway: "lane" })), roads);
  assert.equal(bits(line({ waterway: "river" })), roads | 1 << THEMES.indexOf("land"));
  // (poi: with its pieces by kind.)
  assert.equal(bits(line({ "piste:type": "downhill" })), roads | 1 | (-1 << PIECE));
  // (Another name's, with no loose ends: not counted.)
  assert.equal(bits(line({ highway: "path" }), line({ waterway: "river", name: "B" }), line({ waterway: "river", name: "B" })), roads);
});
