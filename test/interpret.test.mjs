// Tests for js/interpret.js: a message through to the changed map. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareCatalog } from "../js/catalog.js";
import { emptySpec } from "../js/spec.js";
import { interpret } from "../js/interpret.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const noPlaces = async () => new Response("", { status: 404 });

// Names in the area, as js/data.js findNamed would find them.
const NAMED = { walmart: { tags: { shop: "supermarket", brand: "Walmart" }, types: "nwr", count: 3 } };
const chat = async (text) => {
  const asked = [];
  const lookup = async (name) => (asked.push(name), NAMED[name.toLowerCase()] || null);
  const spec = emptySpec();
  const out = await interpret({ catalog, spec, text, fetch: noPlaces, lookup });
  return { ...out, spec, asked };
};

test("a name in the plural finds the places named in the singular", async () => {
  const { spec, asked } = await chat("show walmarts");
  assert.deepEqual(spec.layers.map((l) => l.label), ["Walmart"]);
  assert.deepEqual(asked, ["walmarts", "walmart"]);
});

test("a name found as typed isn't looked up again", async () => {
  const { spec, asked } = await chat("show walmart");
  assert.deepEqual(spec.layers.map((l) => l.label), ["Walmart"]);
  assert.deepEqual(asked, ["walmart"]);
});

test("a name that isn't anywhere still isn't understood", async () => {
  const { by, asked } = await chat("show zellers");
  assert.equal(by, "nobody");
  assert.deepEqual(asked, ["zellers", "zeller"]);
});
