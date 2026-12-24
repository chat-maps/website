// The code's layers (#922): the readers (js/gob, js/goblin), what they and the SQL engine
// share (js/shared) and the SQL engine (js/sql) import nothing from the map (js/map), so
// they run without it: in a worker, in Node, in a CLI.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAYERS = ["js/gob", "js/goblin", "js/shared", "js/sql"];
const files = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".js") ? [`${dir}/${e.name}`] : []));

test("the readers, js/shared and the SQL engine import nothing from js/map", () => {
  const bad = [];
  for (const f of LAYERS.flatMap(files)) {
    for (const [, spec] of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:\bfrom|\bimport\s*\(|new URL\()\s*["']([^"']+)["']/g)) {
      if (!spec.startsWith(".")) continue;
      const to = relative(ROOT, normalize(join(ROOT, dirname(f), spec))).split("\\").join("/");
      if (to.startsWith("js/map/")) bad.push(`${f} -> ${to}`);
    }
  }
  assert.deepEqual(bad, []);
});
