import { test } from "node:test";
import assert from "node:assert/strict";
import { toCSV, toGeoJSON, toSheets } from "../js/sqlpage/export.js";

test("toCSV: quotes what needs it, nulls empty", () => {
  assert.equal(toCSV(["a", "b"], [[1, 'say "hi", ok'], [null, "x\ny"]]), 'a,b\r\n1,"say ""hi"", ok"\r\n,"x\ny"\r\n');
});

test("toGeoJSON: shape before geom, tags as an object", () => {
  const g = toGeoJSON(["name", "tags", "geom", "shape"], [["A", '{"k":"v"}', '{"type":"Point","coordinates":[1,2]}', '{"type":"LineString","coordinates":[[0,0],[1,1]]}']]);
  assert.equal(g.features[0].geometry.type, "LineString");
  assert.deepEqual(g.features[0].properties, { name: "A", tags: { k: "v" } });
});

test("toGeoJSON: OpenStreetMap's credit, as the map's export has it", () => {
  assert.deepEqual(toGeoJSON(["n", "lon", "lat"], [[1, 3, 4]]).credits, [{ name: "© OpenStreetMap contributors", licence: "ODbL 1.0", url: "https://www.openstreetmap.org/copyright" }]);
});

test("toGeoJSON: lon and lat as a point; none: null", () => {
  assert.deepEqual(toGeoJSON(["n", "lon", "lat"], [[1, 3, 4]]).features[0].geometry, { type: "Point", coordinates: [3, 4] });
  assert.equal(toGeoJSON(["n"], [[1]]), null);
});

test("toSheets: links kept, text that looks like something else marked, long values said (#1341)", () => {
  const got = toSheets(["osm", "v"], [["w45", "https://www.example.com/a?b=1&c=2"], ["n1", "[photo](https://example.com/p)"], [1.5, null], ["Café <b>", "01234"], ["a\nb", "=1+1"], ["x".repeat(50001), "{}"]], (i, k) => i === 5 && k === 1);
  const cells = [...got.html.matchAll(/<td(.*?)<\/td>/g)].map((m) => m[1]);
  const marked = (c) => /data-sheets-value/.test(c) && /mso-number-format:'\\@'/.test(c);
  assert.match(cells[0], /<a href="https:\/\/www.openstreetmap.org\/way\/45">w45<\/a>$/);
  assert.match(cells[1], /<a href="https:\/\/www.example.com\/a\?b=1&amp;c=2">https:\/\/www.example.com\/a\?b=1&amp;c=2<\/a>$/, "the whole address");
  assert.match(cells[3], /<a href="https:\/\/example.com\/p">photo<\/a>$/);
  assert.deepEqual(cells.slice(4, 7), [">1.5", ">", ">Café &lt;b&gt;"]);
  for (const k of [0, 1, 3]) assert.ok(!marked(cells[k]), "a link says it's text");
  for (const k of [7, 9]) assert.ok(marked(cells[k]), cells[k]);
  assert.match(cells[8], /a<br[^>]*>b$/);
  assert.match(cells[10], /left out: 50,001 characters/);
  assert.match(cells[11], /left out: a huge shape/);
  assert.equal(got.out, 2);
  assert.equal(got.text.split("\n")[1], "w45\thttps://www.example.com/a?b=1&c=2");
  assert.ok(got.text.includes('"a\nb"\t=1+1'));
});
