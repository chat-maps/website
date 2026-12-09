// Tests for js/core/sessionlog.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { logEvent, setContext, formatLog, clearLog } from "../js/core/sessionlog.js";

test("formatLog includes context, multi-line entries and final state", () => {
  clearLog();
  setContext("gpu", "nvidia turing, shader-f16");
  logEvent("user", "draw roads in Kitchener");
  logEvent("model", 'Qwen3-1.7B, 2.1s\nraw reply:\n<think>\n\n</think>\n{"title":"Kitchener"}');
  const text = formatLog({ spec: { title: "Kitchener", layers: [] } });
  assert.match(text, /^# chat-map session log/);
  assert.match(text, /gpu: nvidia turing, shader-f16/);
  assert.match(text, /\] user: draw roads in Kitchener/);
  // continuation lines are indented under their entry, raw reply kept verbatim
  assert.match(text, /\] model: Qwen3-1\.7B, 2\.1s\n    raw reply:\n    <think>\n    \n    <\/think>\n    \{"title":"Kitchener"\}/);
  assert.match(text, /## final spec\n\{\n "title": "Kitchener"/);
});

test("very long entries are clipped and old entries dropped", () => {
  clearLog();
  logEvent("model", "x".repeat(30000));
  assert.match(formatLog(), /… \[10000 more chars\]/);
  clearLog();
  for (let i = 0; i < 1100; i++) logEvent("app", `entry ${i}`);
  const text = formatLog();
  assert.doesNotMatch(text, /entry 99\n/);
  assert.match(text, /entry 1099/);
});
