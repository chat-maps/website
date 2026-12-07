// Tests for the model-output parsing in js/llm.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseModelJSON } from "../js/llm.js";

test("parseModelJSON accepts plain JSON", () => {
  assert.deepEqual(parseModelJSON('{"a":1}'), { a: 1 });
});

test("parseModelJSON strips a leading think block", () => {
  const text = '<think>\n\n</think>\n\n{"title":"Kitchener","places":["Kitchener, Ontario, Canada"]}';
  assert.deepEqual(parseModelJSON(text), { title: "Kitchener", places: ["Kitchener, Ontario, Canada"] });
  assert.deepEqual(parseModelJSON('<think>plan: use {braces}</think>{"b":2}'), { b: 2 });
});

test("parseModelJSON takes the JSON object out of surrounding text", () => {
  assert.deepEqual(parseModelJSON('Here you go:\n```json\n{"c":[1,2]}\n```'), { c: [1, 2] });
});

test("parseModelJSON rejects text without JSON", () => {
  assert.throws(() => parseModelJSON("<think></think> sorry"), /invalid JSON/);
});
