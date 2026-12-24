// "Colour by" a field colours by it, not a filter on its classes' words (issue #309).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";
import { fieldsFor } from "../js/map/plugins/index.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const say = async (spec, text) => interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
const shown = (spec) => spec.layers.map((l) => [l.label, l.where || [], l.style.colorBy]);

test("'colour by open now' on a layer there colours it, with no filter", async () => {
  const spec = emptySpec();
  await say(spec, "restaurants");
  await say(spec, "colour by open now");
  assert.deepEqual(shown(spec), [["restaurants", [], "open.now"]]);
  await say(spec, "color by chain");
  assert.deepEqual(shown(spec), [["restaurants", [], "chain.kind"]]);
});

test("'cafes coloured by chain or not' adds cafes, coloured", async () => {
  const spec = emptySpec();
  await say(spec, "cafes coloured by chain or not");
  assert.deepEqual(shown(spec), [["cafes", [], "chain.kind"]]);
  const two = emptySpec();
  await say(two, "restaurants and cafes coloured by open now");
  assert.deepEqual(shown(two), [["restaurants", [], "open.now"], ["cafes", [], "open.now"]]);
});

test("filters are still filters", async () => {
  const spec = emptySpec();
  await say(spec, "cafes open now");
  await say(spec, "only independent");
  assert.deepEqual(shown(spec), [["cafes", [{ field: "open.now", op: "in", value: ["open"] }, { field: "chain.kind", op: "in", value: ["independent"] }], ""]]);
});
