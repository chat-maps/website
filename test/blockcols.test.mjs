// The name index's blocks by columns (names-10, #1152): js/goblin/blockcols.js reads what
// goblin-rs writes, to the byte. (The same blocks are its own test's: blockcols.rs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blockText } from "../js/goblin/blockcols.js";

const BLOCKS = JSON.parse(readFileSync(new URL("fixtures/blockcols.json", import.meta.url), "utf8"));

test("a block by columns: the text it was, its odd values too", () => {
  assert.ok(BLOCKS.filter(([, , b]) => !b.startsWith("00")).length > 8);
  for (const [table, text, block] of BLOCKS) assert.equal(blockText(new Uint8Array(Buffer.from(block, "hex"))), text, table);
});

test("a block cut short: refused, or not its text", () => {
  for (const [table, text, block] of BLOCKS) {
    const b = new Uint8Array(Buffer.from(block, "hex"));
    for (let i = 0; i < b.length; i++) {
      let got = null;
      try { got = blockText(b.subarray(0, i)); } catch { continue; }
      assert.notEqual(got, text, `${table}: ${i} of ${b.length}`);
    }
  }
});
