import { test } from "node:test";
import assert from "node:assert/strict";

// A stand-in for js/map/core/gobworker.js that counts what it's asked.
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
  const { sizeOf } = await import("../js/map/core/data.js");
  const box = [-80.6, 43.35, -80.35, 43.55];
  assert.deepEqual(await sizeOf(box), { tooBig: false, tiles: 4, bytes: undefined, reads: undefined, themes: undefined });
  assert.deepEqual(await sizeOf([...box]), { tooBig: false, tiles: 4, bytes: undefined, reads: undefined, themes: undefined });
  assert.equal(asked.filter((op) => op === "tileCount").length, 1);
  // Another box: asked.
  await sizeOf([0, 0, 1, 1]);
  assert.equal(asked.filter((op) => op === "tileCount").length, 2);
});

test("a big query's refusal says what it would read, and why: the one or two themes most of it is", async () => {
  const { readsWhy } = await import("../js/map/core/data.js");
  const head = "finding them here would read 34 MB of map data, and the limit is 20 MB.";
  assert.equal(readsWhy(34e6, { land: 31e6, poi: 2e6 }), `${head} Most of it is 31 MB of land data (forests, fields, lakes), read whole from each map tile that has one of them.`);
  assert.equal(readsWhy(34e6, { land: 12e6, poi: 10e6, roads: 9e6 }), `${head} Most of it is 12 MB of land data (forests, fields, lakes) and 10 MB of points of interest, from each map tile that has one of them.`);
  assert.equal(readsWhy(34e6, { land: 8e6, roads: 7e6, poi: 7e6 }), head);
  assert.equal(readsWhy(34e6), head);
});
