import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXAMPLES } from "../js/fiddle/examples.js";

// fiddle-api.md is what other agents read to write scripts: it carries the API's types and
// the first examples as they are.
test("fiddle-api.md: the API and examples as they are", () => {
  const doc = readFileSync(new URL("../fiddle-api.md", import.meta.url), "utf8");
  const dts = readFileSync(new URL("../js/fiddle/osm.d.ts", import.meta.url), "utf8").trimEnd();
  assert.ok(doc.includes(dts), "fiddle-api.md: js/fiddle/osm.d.ts changed; copy it in");
  for (const e of EXAMPLES.slice(0, 3)) assert.ok(doc.includes(e.code), `fiddle-api.md: example "${e.name}" changed; copy it in`);
});
