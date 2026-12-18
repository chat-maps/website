import { test } from "node:test";
import assert from "node:assert/strict";
import { paramsOf, valueOf } from "../js/sql/params.js";

test("paramsOf: each name once, in order; not in strings or comments", () => {
  assert.deepEqual(paramsOf("select * from t where a = :place and b = @n and c = :place -- :not\n and d = ':no' and e = $x /* :nor */"), [":place", "@n", "$x"]);
  assert.deepEqual(paramsOf("select '12:30', x::text"), []);
});

test("valueOf: numbers, text, empty as NULL", () => {
  assert.equal(valueOf("6"), 6);
  assert.equal(valueOf("-1.5"), -1.5);
  assert.equal(valueOf("Ontario"), "Ontario");
  assert.equal(valueOf("6a"), "6a");
  assert.equal(valueOf(""), null);
});
