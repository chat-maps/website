import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/map/core/gobworker.js: a layer of two pieces of one named
// trail that don't meet, so its gaps are looked for.
const seen = [];
const way = (id, coordinates) => ({ type: "Feature", properties: { "@type": "way", "@id": id, highway: "path", name: "Trail" }, geometry: { type: "LineString", coordinates } });
globalThis.Worker = class {
  postMessage(m) {
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { guid: "build1" } });
    if (m.op === "tileCount") return reply({ result: 4 });
    if (m.op === "query") {
      seen.push(m.q.filter[0]);
      const features = m.q.filter[0] === "layer" ? [way(1, [[0, 0], [0.001, 0]]), way(2, [[0.002, 0], [0.003, 0]])] : [];
      return reply({ result: { type: "FeatureCollection", features } });
    }
  }
};

const layer = { id: "L1", label: "trails", tags: { highway: "path" }, types: "w" };

test("a layer is handed over to draw as read, before its gaps are looked for (issue #286)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const firsts = [];
  const r = await fetchLayer(layer, [-0.01, -0.01, 0.01, 0.01], { onFirst: (fc) => firsts.push({ n: fc.features.length, asked: [...seen] }) });
  assert.deepEqual(seen, ["layer", "names"]);
  assert.deepEqual(firsts, [{ n: 2, asked: ["layer"] }]);
  // Copies: what's drawn first isn't changed by the facts added after.
  assert.equal(r.geojson.features.length, 2);
});

test("no early draw when a filter needs a plugin's fact first (a wait between buses)", async () => {
  const { fetchLayer } = await import("../js/map/core/data.js");
  const firsts = [];
  await fetchLayer({ id: "L2", label: "frequent bus routes", tags: { type: "route", route: "bus", interval: "<=15" }, types: "r" }, [-0.01, -0.01, 0.01, 0.01], { onFirst: () => firsts.push(1) });
  assert.deepEqual(firsts, []);
});
