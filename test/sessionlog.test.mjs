// Tests for js/map/core/sessionlog.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { logEvent, setContext, formatLog, clearLog, restoreLog } from "../js/map/core/sessionlog.js";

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

test("clearing the log (a new map) starts its clock again; restoring keeps the old start", async () => {
  clearLog();
  const t0 = Date.parse(/started: (\S+)/.exec(formatLog())[1]);
  await new Promise((r) => setTimeout(r, 15));
  clearLog({ context: false });
  const t1 = Date.parse(/started: (\S+)/.exec(formatLog())[1]);
  assert.ok(t1 > t0, "started again");
  restoreLog([{ t: "2026-01-01T00:00:00.000Z", kind: "user", text: "parks" }]);
  assert.match(formatLog(), /started: 2026-01-01T00:00:00.000Z/);
  clearLog();
});
