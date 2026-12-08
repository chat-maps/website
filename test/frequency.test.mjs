import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec, applyActions } from "../js/spec.js";
import { parseRequest } from "../js/parse.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));

test("'high frequency bus routes' adds frequent bus routes without the model", () => {
  const spec = emptySpec();
  const r = parseRequest(catalog, spec, "show high frequency bus routes");
  applyActions(catalog, spec, r, "show high frequency bus routes");
  assert.equal(spec.layers[0].conceptId, "x/bus-frequent");
  assert.deepEqual(spec.layers[0].tags, { type: "route", route: "bus", interval: "<=15" });
});
