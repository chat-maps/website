import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fiddleApi } from "../tools/fiddle-api.mjs";

// fiddle-api.md is what other agents read to write scripts: its API and examples are
// js/fiddle's as they are.
test("fiddle-api.md: the API and examples as they are", () => {
  const doc = readFileSync(new URL("../fiddle-api.md", import.meta.url), "utf8");
  assert.equal(doc, fiddleApi(), "fiddle-api.md is behind: node tools/fiddle-api.mjs");
});
