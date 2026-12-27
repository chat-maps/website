// A layer of areas too big to load whole (#1242): only its bigger ones, where the build has the
// small ones in blocks of their own (index.kinds.split) and that's light.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.location = new URL("http://localhost/map?goblinurl=/goblins/test");
const SPLIT = 10000;
const asked = [];
let big = 3e6; // what the bigger areas alone read
globalThis.Worker = class {
  postMessage(m) {
    asked.push(m);
    const reply = (result) => queueMicrotask(() => this.onmessage({ data: { id: m.id, result } }));
    if (m.op === "open") return reply({ extent: [-180, -90, 180, 90], info: { split: SPLIT } });
    if (m.op === "tileCount") return reply(900);
    if (m.op === "tileBytes") return reply(900e6);
    if (m.op === "size") return reply({ tiles: 900, bytes: 900e6, plans: m.filters.map(() => ({ bytes: 60e6, themes: {} })) });
    if (m.op === "queryPlan") return reply({ bytes: m.opts?.minArea ? big : 60e6, themes: {} });
  }
};
const { sizeOf, isLight } = await import("../js/map/core/data.js");
const lakes = { id: "L1", tags: { natural: "water" }, types: "nwr" };

test("too big a layer of areas: those of the split's size or more, if light", async () => {
  const s = await sizeOf([-5, 41, 9, 51], lakes);
  assert.equal(s.tooBig, false);
  assert.equal(s.least, SPLIT);
  assert.deepEqual(asked.find((m) => m.opts?.minArea)?.opts, { coarseShapes: true, minArea: SPLIT });
  assert.equal(await isLight([-5, 41, 9, 51], lakes), true);
});

test("too big still, if the bigger ones aren't light either", async () => {
  big = 40e6;
  const s = await sizeOf([-6, 41, 9, 51], lakes);
  assert.equal(s.tooBig, true);
  assert.equal(s.least, undefined);
});

test("not a layer of points and small areas alike", async () => {
  big = 3e6;
  assert.equal((await sizeOf([-7, 41, 9, 51], { id: "L2", tags: { leisure: "playground" }, types: "nwr" })).tooBig, true);
});
