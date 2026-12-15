// Sizes as fields (js/plugins/size): filtering a layer by area or length. Issue #239.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields } from "../js/plugins/index.js";
import { filterTest } from "../js/core/where.js";

let id = 0;
const f = (geometry, tags = {}, type = "way", fid = ++id) => ({ type: "Feature", geometry, properties: { "@type": type, "@id": fid, ...tags } });
// A square about `m` metres a side, near Waterloo.
const square = (m, x = -80.5, y = 43.45) => {
  const dy = m / 111320, dx = m / (111320 * Math.cos((y * Math.PI) / 180));
  return { type: "Polygon", coordinates: [[[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy], [x, y]]] };
};
const line = (m, x = -80.5, y = 43.45) => ({ type: "LineString", coordinates: [[x, y], [x, y + m / 111320]] });

async function read(layer, features) {
  const r = await enrichLayer(features, layer, { bbox: [-81, 43, -80, 44] });
  return { features: r.features, fields: fitFields(r.fields, r.features) };
}

test("an area's hectares, a line's kilometres, a point neither", async () => {
  const { features } = await read({ tags: { natural: "water" } }, [f(square(100)), f(line(2500)), f({ type: "Point", coordinates: [-80.5, 43.45] }, {}, "node")]);
  const [a, l, p] = features.map((x) => x.properties);
  assert.ok(Math.abs(a["_size.area"] - 1) < 0.01, `about 1 ha: ${a["_size.area"]}`);
  assert.equal(a["_size.length"], undefined);
  assert.ok(Math.abs(l["_size.length"] - 2.5) < 0.01, `about 2.5 km: ${l["_size.length"]}`);
  assert.equal(l["_size.area"], undefined);
  assert.equal(p["_size.area"], undefined);
  assert.equal(p["_size.length"], undefined);
});

test("a thing in pieces counts once, whole", async () => {
  const { features } = await read({ tags: { natural: "water" } }, [f(square(100), {}, "way", 7), f(square(100, -80.49), {}, "way", 7)]);
  for (const x of features) assert.ok(Math.abs(x.properties["_size.area"] - 2) < 0.02);
});

test("show only the ones at least 10 ha", async () => {
  const { features, fields } = await read({ tags: { natural: "wetland" } }, [f(square(100)), f(square(500)), f(square(1000))]);
  const keep = filterTest([{ field: "size.area", op: ">=", value: 10 }], fields);
  assert.deepEqual(features.filter((x) => keep(x.properties)).map((x) => Math.round(x.properties["_size.area"])), [25, 100]);
});

test("the filter says it in hectares and kilometres", async () => {
  const { fields } = await read({ tags: { highway: "path" } }, [f(line(100))]);
  const area = fields.find((x) => x.key === "size.area"), length = fields.find((x) => x.key === "size.length");
  assert.equal(area.format(12), "12 ha");
  assert.equal(length.format(5), "5.0 km");
});

test("not for a plugin's own layer (a sheet, census tracts)", async () => {
  const r = await enrichLayer([], { source: { plugin: "sheet", id: "x" } }, { bbox: [-81, 43, -80, 44] });
  assert.equal(r.fields.some((x) => x.key.startsWith("size.")), false);
});
