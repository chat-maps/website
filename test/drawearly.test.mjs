import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/map/core/gobworker.js: a layer of two lifts,
// so where they arrive is looked up.
const seen = [], boxes = [];
const way = (id, coordinates) => ({ type: "Feature", properties: { "@type": "way", "@id": id, aerialway: "chair_lift", name: "Lift" }, geometry: { type: "LineString", coordinates } });
globalThis.Worker = class {
  postMessage(m) {
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { guid: "build1" } });
    if (m.op === "tileCount") return reply({ result: 4 });
    if (m.op === "query") {
      seen.push(m.q.filter[0]);
      if (m.q.boxes) boxes.push(m.q.boxes);
      const features = m.q.filter[0] === "layer" ? [way(1, [[0, 0], [0.001, 0]]), way(2, [[0.002, 0], [0.003, 0]])] : [];
      return reply({ result: { type: "FeatureCollection", features } });
    }
  }
};

const layer = { id: "L1", label: "lifts", tags: { aerialway: "chair_lift" }, types: "w" };

test("a layer is handed over to draw as read, before its plugins look things up (issue #286)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const firsts = [];
  const r = await fetchLayer(layer, [-0.01, -0.01, 0.01, 0.01], { onFirst: (fc) => firsts.push({ n: fc.features.length, asked: [...seen] }) });
  assert.equal(seen[0], "layer");
  assert.ok(seen.length > 1, "something looked up after");
  assert.deepEqual(firsts, [{ n: 2, asked: ["layer"] }]);
  // Copies: what's drawn first isn't changed by the facts added after.
  assert.equal(r.geojson.features.length, 2);
});

test("only what's in the area is drawn early, and looked up round (peaks in Canada, not its box's)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const { clipToArea } = await import("../js/shared/area.js");
  const west = { type: "Polygon", coordinates: [[[-0.01, -0.01], [0.0015, -0.01], [0.0015, 0.01], [-0.01, 0.01], [-0.01, -0.01]]] };
  const firsts = [];
  boxes.length = 0;
  const r = await fetchLayer(layer, [-0.01, -0.01, 0.01, 0.01], { cut: Promise.resolve([west]), onFirst: (fc) => firsts.push(fc.features.map((f) => f.properties["@id"])) });
  assert.deepEqual(firsts, [[1]]);
  assert.deepEqual(r.geojson.features.map((f) => f.properties["@id"]), [1]);
  assert.equal(r.stats.read, 2);
  assert.ok(boxes.length && boxes.flat().every((b) => b[0] < 0.0015), "nothing looked for round the other lift only");
  assert.equal(clipToArea(r.geojson, [west]).features.length, 1);
});

test("no early draw when a filter needs a plugin's fact first (a wait between buses)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const firsts = [];
  await fetchLayer({ id: "L2", label: "frequent bus routes", tags: { type: "route", route: "bus", interval: "<=15" }, types: "r" }, [-0.01, -0.01, 0.01, 0.01], { onFirst: () => firsts.push(1) });
  assert.deepEqual(firsts, []);
});

test("a layer's lines are only those with its tags: a gap between two of a name isn't filled, nor looked for (#983)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  seen.length = 0;
  const r = await fetchLayer({ id: "L3", label: "trails", tags: { highway: "path" }, types: "w" }, [-0.01, -0.01, 0.01, 0.01]);
  assert.ok(!seen.includes("names"));
  assert.equal(r.geojson.features.length, 2);
});
