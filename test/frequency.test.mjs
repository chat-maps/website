import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bestInterval, layerFilter } from "../js/data.js";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec, applyActions } from "../js/spec.js";
import { parseRequest } from "../js/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("bestInterval takes the shortest wait from interval and interval:conditional", () => {
  assert.equal(bestInterval({ interval: "30", "interval:conditional": "15 @ (Mo-Fr 06:50-18:45); 60 @ PH" }), 15);
  assert.equal(bestInterval({ interval: "30", "interval:conditional": "15 @ (Mo-Fr 05:35-07:05); 10 @ (Mo-Fr 07:05-18:05)" }), 10);
  assert.equal(bestInterval({ interval: "01:00" }), 60);
  assert.ok(Number.isNaN(bestInterval({ ref: "7" })));
});

test("a value like <=15 compares numbers", () => {
  const f = layerFilter({ tags: { type: "route", route: "bus", interval: "<=15" }, types: "rel" });
  assert.ok(f({ type: "route", route: "bus", interval: "30", "interval:conditional": "15 @ (Mo-Fr 07:00-09:00)" }, "relation"));
  assert.ok(!f({ type: "route", route: "bus", interval: "30" }, "relation"));
  assert.ok(!f({ type: "route", route: "bus" }, "relation"));
  assert.ok(!f({ type: "route", route: "tram", interval: "5" }, "relation"));
});

test("'high frequency bus routes' adds frequent bus routes without the model", () => {
  const spec = emptySpec();
  const r = parseRequest(catalog, spec, "show high frequency bus routes");
  applyActions(catalog, spec, r, "show high frequency bus routes");
  assert.equal(spec.layers[0].conceptId, "x/bus-frequent");
  assert.deepEqual(spec.layers[0].tags, { type: "route", route: "bus", interval: "<=15" });
});
