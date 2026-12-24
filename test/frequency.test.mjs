import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec, applyActions } from "../js/map/core/spec.js";
import { parseRequest } from "../js/map/core/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("'high frequency bus routes' adds frequent bus routes without the model", () => {
  const spec = emptySpec();
  const r = parseRequest(catalog, spec, "show high frequency bus routes");
  applyActions(catalog, spec, r, "show high frequency bus routes");
  assert.equal(spec.layers[0].conceptId, "x/bus-frequent");
  assert.deepEqual(spec.layers[0].tags, { type: "route", route: "bus", interval: "<=15" });
});

test("'frequent trains' is one layer of frequent rail routes, not frequent transit plus every train", () => {
  const spec = emptySpec();
  const text = "frequent buses in purple, frequent trains in green";
  applyActions(catalog, spec, parseRequest(catalog, spec, text), text);
  assert.deepEqual(spec.layers.map((l) => [l.conceptId, l.style.color]), [["x/bus-frequent", "#9333ea"], ["x/rail-frequent", "#16a34a"]]);
  assert.deepEqual(spec.layers[1].tags, { type: "route", route: ["light_rail", "tram", "train", "subway"], interval: "<=15" });
});
