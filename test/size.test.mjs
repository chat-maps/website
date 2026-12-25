// Sizes as fields (js/map/plugins/size): filtering a layer by area or length. Issue #239.

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields } from "../js/map/plugins/index.js";
import { filterTest } from "../js/map/core/where.js";
import { measure } from "../js/shared/measure.js";
import { joinPieces } from "../js/map/core/joined.js";

let id = 0;
const f = (geometry, tags = {}, type = "way", fid = ++id) => ({ type: "Feature", geometry, properties: { "@type": type, "@id": fid, ...tags } });
// A square about `m` metres a side, near Waterloo.
const square = (m, x = -80.5, y = 43.45) => {
  const dy = m / 111320, dx = m / (111320 * Math.cos((y * Math.PI) / 180));
  return { type: "Polygon", coordinates: [[[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy], [x, y]]] };
};
// A line `m` metres north from (x, y).
const line = (m, x = -80.5, y = 43.45) => ({ type: "LineString", coordinates: [[x, y], [x, y + m / 111320]] });

// As the app reads and draws a layer: enriched, then joined and measured (js/main.js refilter).
async function read(layer, features) {
  const r = await enrichLayer(features, layer, { bbox: [-81, 43, -80, 44] });
  measure(joinPieces({ type: "FeatureCollection", features: r.features }));
  return { features: r.features, fields: fitFields(r.fields, r.features) };
}
const value = (fields, key, x) => fields.find((f) => f.key === key).value(x.properties);

test("an area's km², a line's kilometres, a point neither", async () => {
  const { features, fields } = await read({ tags: { natural: "water" } }, [f(square(100)), f(line(2500)), f({ type: "Point", coordinates: [-80.5, 43.45] }, {}, "node")]);
  const [a, l, p] = features;
  assert.ok(Math.abs(value(fields, "size.area", a) - 0.01) < 0.0001, `about 0.01 km²: ${value(fields, "size.area", a)}`);
  assert.equal(value(fields, "size.length", a), null);
  assert.ok(Math.abs(value(fields, "size.length", l) - 2.5) < 0.01);
  assert.equal(value(fields, "size.area", l), null);
  assert.equal(value(fields, "size.area", p), null);
  assert.equal(value(fields, "size.length", p), null);
});

test("show only the ones at least 0.1 km²", async () => {
  const { features, fields } = await read({ tags: { natural: "wetland" } }, [f(square(100)), f(square(500)), f(square(1000))]);
  const keep = filterTest([{ field: "size.area", op: ">=", value: 0.1 }], fields);
  assert.deepEqual(features.filter((x) => keep(x.properties)).map((x) => Math.round(value(fields, "size.area", x) * 100) / 100), [0.25, 1]);
});

test("a trail in pieces passes by its whole length", async () => {
  // Three 800 m pieces of one named trail, end to end: 2.4 km together.
  const pieces = [0, 1, 2].map((i) => f(line(800, -80.5, 43.45 + (i * 800) / 111320), { name: "Spur Line Trail", highway: "path" }));
  const short = f(line(800, -80.4), { name: "Short Trail", highway: "path" });
  const { features, fields } = await read({ tags: { highway: "path" } }, [...pieces, short]);
  const keep = filterTest([{ field: "size.length", op: ">=", value: 1 }], fields);
  assert.deepEqual([...new Set(features.filter((x) => keep(x.properties)).map((x) => x.properties.name))], ["Spur Line Trail"]);
});

test("the filter says it in km² (m² when small) and kilometres", async () => {
  const { fields } = await read({ tags: { highway: "path" } }, [f(line(100))]);
  const area = fields.find((x) => x.key === "size.area");
  assert.equal(area.label, "area (km²)");
  assert.equal(area.format(12), "12 km²");
  assert.equal(area.format(0.12), "0.12 km²");
  assert.equal(area.format(0.00095), "950 m²");
  assert.equal(fields.find((x) => x.key === "size.length").format(5), "5.0 km");
});

test("not for a plugin's own layer (a sheet, census tracts)", async () => {
  const r = await enrichLayer([], { source: { plugin: "sheet", id: "x" } }, { bbox: [-81, 43, -80, 44] });
  assert.equal(r.fields.some((x) => x.key.startsWith("size.")), false);
});

test("the chat's areas: km², and hectares, acres or m² as km²", async () => {
  const { filterRequest } = await import("../js/map/core/where.js");
  const { fieldsFor } = await import("../js/map/plugins/index.js");
  const layer = { id: "L1", label: "parks", tags: { leisure: "park" } };
  const fields = fieldsFor(layer);
  const ask = (t) => filterRequest(t, [{ layer, fields }])?.where || null;
  const area = (op, value) => [{ field: "size.area", op, value }];
  assert.deepEqual(ask("parks over 2 km²"), area(">", 2));
  assert.deepEqual(ask("parks over 2 km2"), area(">", 2));
  assert.deepEqual(ask("parks with an area over 2"), area(">", 2));
  assert.deepEqual(ask("parks over 50 ha"), area(">", 0.5));
  assert.deepEqual(ask("parks over 10 acres"), area(">", 0.040469));
  assert.deepEqual(ask("parks under 5,000 m²"), area("<", 0.005));
  assert.deepEqual(ask("parks longer than 2 km"), [{ field: "size.length", op: ">", value: 2 }], "km: still length");
});
