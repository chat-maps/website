import { test } from "node:test";
import assert from "node:assert/strict";
import { norm } from "../js/map/core/filters.js";

// tools/goblin-rs/src/themes.rs's norm_tests: the same.
test("norm: accents go from Latin, Greek and Cyrillic; other scripts keep their marks (issue #335)", () => {
  const cases = [["Café", "cafe"], ["Hà Nội", "ha noi"], ["McDonald's", "mcdonalds"], ["バス", "バス"], ["ﾊﾞｽ", "バス"], ["ぶどう", "ぶどう"], ["दिल्ली", "दिल्ली"], ["กรุงเทพ", "กรุงเทพ"], ["Ελληνικά", "ελληνικα"]];
  // (Left decomposed, #580: バス as ハ, its mark, ス.)
  for (const [a, b] of cases) assert.equal(norm(a).trim(), b.normalize("NFD"), a);
  assert.notEqual(norm("バス"), norm("ハス"));
  assert.notEqual(norm("दिल्ली"), norm("दल्ल"));
});

test("norm: Korean typed partway is the start of the whole (#580)", () => {
  const starts = (whole, typed) => norm(whole).trim().startsWith(norm(typed).trim());
  for (const [whole, steps] of [["서울", ["ㅅ", "서", "성", "서우", "서울"]], ["부산", ["ㅂ", "부", "붓", "부사", "부산"]], ["닭갈비", ["다", "달", "닭", "닭가", "닭갈", "닭갈ㅂ", "닭갈비"]]]) {
    for (const t of steps) assert.ok(starts(whole, t), `${t} → ${whole}`);
  }
  // (Still told apart: a final consonant is the next syllable's first, not a vowel's.)
  assert.notEqual(norm("성"), norm("서"));
  assert.notEqual(norm("서울"), norm("설"));
  // (Every final, U+11A8 to U+11C2, has its initials; none left.)
  for (let c = 0x11a8; c <= 0x11c2; c++) assert.doesNotMatch(norm(String.fromCharCode(0x1100, 0x1161, c)), /[\u11A8-\u11C2]/);
});
