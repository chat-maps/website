import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// An unclosed { swallows the rest of the file into one rule or @media block (#648's first try).
test("every stylesheet's braces balance", () => {
  for (const f of readdirSync("css").filter((f) => f.endsWith(".css"))) {
    const s = readFileSync(`css/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    for (const c of s) {
      if (c === "{") depth++;
      if (c === "}") depth--;
      assert.ok(depth >= 0, `${f}: a } with no {`);
    }
    assert.equal(depth, 0, `${f}: ${depth} { left open`);
  }
});
