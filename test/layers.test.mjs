// The code's layers (#922): the readers (js/gob, js/goblin), what they and the SQL engine
// share (js/shared) and the SQL engine (js/sqlwasm) import nothing from the pages (js/map, the
// map; js/sqlpage, the SQL page) and use no page, so they run without one: in a worker, in
// Node, in a CLI.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAYERS = ["js/gob", "js/goblin", "js/shared", "js/sqlwasm"];
const files = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".js") ? [`${dir}/${e.name}`] : []));

test("the readers, js/shared and the SQL engine import nothing from the pages", () => {
  const bad = [];
  for (const f of LAYERS.flatMap(files)) {
    for (const [, spec] of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:\bfrom|\bimport\s*\(|new URL\()\s*["']([^"']+)["']/g)) {
      if (!spec.startsWith(".")) continue;
      const to = relative(ROOT, normalize(join(ROOT, dirname(f), spec))).split("\\").join("/");
      if (to.startsWith("js/map/") || to.startsWith("js/sqlpage/")) bad.push(`${f} -> ${to}`);
    }
  }
  assert.deepEqual(bad, []);
});

// What both pages share (js/pages: js/pages/detail.js, a big layer's or result's shapes with
// the detail the map can show) imports from neither, so each can change without the other.
test("what the pages share imports from neither page", () => {
  const bad = [];
  for (const f of files("js/pages")) {
    for (const [, spec] of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:\bfrom|\bimport\s*\(|new URL\()\s*["']([^"']+)["']/g)) {
      if (!spec.startsWith(".")) continue;
      const to = relative(ROOT, normalize(join(ROOT, dirname(f), spec))).split("\\").join("/");
      if (to.startsWith("js/map/") || to.startsWith("js/sqlpage/") || to === "js/main.js") bad.push(`${f} -> ${to}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("nor use a page's document or window", () => {
  const bad = LAYERS.flatMap(files).filter((f) => /\b(document|window)\./.test(readFileSync(join(ROOT, f), "utf8").replace(/\/\/.*$|\/\*[^]*?\*\//gm, "")));
  assert.deepEqual(bad, []);
});
