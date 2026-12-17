import { test } from "node:test";
import assert from "node:assert/strict";
import { norm } from "../js/core/filters.js";

// tools/goblin-rs/src/themes.rs's norm_tests: the same.
test("norm: accents go from Latin, Greek and Cyrillic; other scripts keep their marks (issue #335)", () => {
  const cases = [["Café", "cafe"], ["Hà Nội", "ha noi"], ["McDonald's", "mcdonalds"], ["バス", "バス"], ["ﾊﾞｽ", "バス"], ["ぶどう", "ぶどう"], ["दिल्ली", "दिल्ली"], ["กรุงเทพ", "กรุงเทพ"], ["Ελληνικά", "ελληνικα"]];
  for (const [a, b] of cases) assert.equal(norm(a).trim(), b, a);
  assert.notEqual(norm("バス"), norm("ハス"));
  assert.notEqual(norm("दिल्ली"), norm("दल्ल"));
});
