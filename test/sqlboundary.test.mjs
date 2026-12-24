// The tag rewrite's boundary (#884, js/sql/tageq.js's head): it imports only the
// tokenizer, the tokenizer imports nothing, only db.js imports the rewrite, and what the
// rewrite adds to a query is only what its contract says.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
globalThis.onmessage = null; // (examples.js's imports: tables.js's reader is a worker's)

const ROOT = resolve(import.meta.dirname, "..");
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? (f === "lib" ? [] : files(p)) : /\.m?js$/.test(f) ? [p] : [];
});
// (Each file's imports, static and import(), as paths from the repo's root.)
const importsOf = (p) => [...readFileSync(p, "utf8").matchAll(/\bimport\s*(?:[^'"();]*?\bfrom\s*)?\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map((m) => relative(ROOT, resolve(dirname(p), m[1])));
const graph = Object.fromEntries(files(join(ROOT, "js")).map((p) => [relative(ROOT, p), importsOf(p)]));

test("the tokenizer imports nothing; the rewrite, only the tokenizer", () => {
  assert.deepEqual(graph["js/sql/sqltokens.js"], []);
  assert.deepEqual(graph["js/sql/tageq.js"], ["js/sql/sqltokens.js"]);
});

test("only db.js imports the rewrite", () => {
  assert.deepEqual(Object.keys(graph).filter((f) => graph[f].includes("js/sql/tageq.js")), ["js/sql/db.js"]);
});

test("the rewrite adds only its contract's words to the examples", async () => {
  const { EXAMPLES } = await import("../js/sqlpage/examples.js");
  const { tagEqAsTagIs, tagTestsAsTagCol } = await import("../js/sql/tageq.js");
  const { tokens } = await import("../js/sql/sqltokens.js");
  const ALLOWED = new Set(["tag_is", "_tag", "in", "and", "typeof"]);
  const words = (sql) => tokens(sql).filter((k) => k.t === "word").map((k) => k.s.toLowerCase());
  let changed = 0;
  for (const e of EXAMPLES) {
    const before = new Set(words(e.sql));
    for (const out of [tagEqAsTagIs(e.sql), tagTestsAsTagCol(tagEqAsTagIs(e.sql))]) {
      if (out !== e.sql) changed++;
      const added = words(out).filter((w) => !before.has(w) && !ALLOWED.has(w));
      assert.deepEqual(added, [], e.label);
    }
  }
  assert.ok(changed > 0, "some examples are rewritten");
});
