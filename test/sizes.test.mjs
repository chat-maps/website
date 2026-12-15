import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/core/gobworker.js that counts what it's asked.
const asked = [];
globalThis.Worker = class {
  postMessage(m) {
    asked.push(m.op);
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { guid: "build1" } });
    if (m.op === "tileCount") return reply({ result: 4 });
  }
};

test("a box's size is asked of the worker once, not before every layer's query (issue #286)", async () => {
  const { sizeOf } = await import("../js/core/data.js");
  const box = [-80.6, 43.35, -80.35, 43.55];
  assert.deepEqual(await sizeOf(box), { tooBig: false, tiles: 4, bytes: undefined });
  assert.deepEqual(await sizeOf([...box]), { tooBig: false, tiles: 4, bytes: undefined });
  assert.equal(asked.filter((op) => op === "tileCount").length, 1);
  // Another box: asked.
  await sizeOf([0, 0, 1, 1]);
  assert.equal(asked.filter((op) => op === "tileCount").length, 2);
});
