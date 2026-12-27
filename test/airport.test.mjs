// Airports: military or civilian (issue #1318).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isMilitary } from "../js/map/plugins/airport/index.js";
import { fieldsFor } from "../js/map/plugins/index.js";
import { prepareCatalog } from "../js/map/core/catalog.js";
import { emptySpec } from "../js/map/core/spec.js";
import { interpret } from "../js/map/core/interpret.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const ask = async (text) => {
  const spec = emptySpec();
  await interpret({ catalog, spec, text, fetch: async () => new Response("", { status: 404 }), fields: (l) => fieldsFor(l) });
  return spec.layers.map((l) => [l.label, l.where || []]);
};

test("military: by any of its tags; else civilian", () => {
  assert.equal(isMilitary({ aeroway: "aerodrome", military: "airfield", name: "CFB Trenton" }), true);
  assert.equal(isMilitary({ aeroway: "aerodrome", landuse: "military" }), true);
  assert.equal(isMilitary({ aeroway: "aerodrome", "aerodrome:type": "public;military" }), true);
  assert.equal(isMilitary({ aeroway: "aerodrome", aerodrome: "military" }), true);
  assert.equal(isMilitary({ aeroway: "aerodrome", military: "no" }), false);
  assert.equal(isMilitary({ aeroway: "aerodrome", iata: "YYZ", "aerodrome:type": "international" }), false);
});

test("airports have the field; helipads and parks don't", () => {
  const has = (tags) => fieldsFor({ id: "x", tags }).some((f) => f.key === "airport.use");
  assert.equal(has({ aeroway: "aerodrome" }), true);
  assert.equal(has({ aeroway: "helipad" }), false);
  assert.equal(has({ leisure: "park" }), false);
});

test("'civilian airports', 'airports, only military': airports, only those", async () => {
  assert.deepEqual(await ask("civilian airports"), [["airports", [{ field: "airport.use", op: "in", value: ["civilian"] }]]]);
  assert.deepEqual(await ask("airports, only military"), [["airports", [{ field: "airport.use", op: "in", value: ["military"] }]]]);
  // (As OSM's preset for them, military=airfield: much the same ones.)
  assert.deepEqual(await ask("military airports"), [["military airports", []]]);
});
