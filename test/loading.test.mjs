// The map's note while finer detail loads (js/map/core/loading.js, #1319).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoading } from "../js/map/core/loading.js";

const turn = () => new Promise((ok) => setImmediate(ok));
const setup = (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const root = { hidden: true }, loading = createLoading(root, { after: 400, least: 500 });
  const work = () => { const p = Promise.withResolvers(); loading.during(p.promise).catch(() => {}); return p; };
  return { root, work, tick: (ms) => t.mock.timers.tick(ms) };
};

test("what's quick shows nothing; what isn't, till it's done", async (t) => {
  const { root, work, tick } = setup(t);
  const quick = work();
  tick(399);
  quick.resolve();
  await turn();
  tick(5000);
  assert.equal(root.hidden, true);
  const slow = work();
  tick(400);
  assert.equal(root.hidden, false);
  tick(600);
  slow.resolve();
  await turn();
  tick(0);
  assert.equal(root.hidden, true);
});

test("done just after it's shown: there long enough to read, and if more begins, it stays", async (t) => {
  const { root, work, tick } = setup(t);
  const one = work();
  tick(410);
  one.resolve();
  await turn();
  tick(480);
  assert.equal(root.hidden, false);
  const two = work();
  tick(5000);
  assert.equal(root.hidden, false);
  two.resolve();
  await turn();
  tick(0);
  assert.equal(root.hidden, true);
});

test("several at once: till the last; one that fails is done", async (t) => {
  const { root, work, tick } = setup(t);
  const [a, b] = [work(), work()];
  tick(1000);
  a.reject(new Error("offline"));
  await turn();
  tick(1000);
  assert.equal(root.hidden, false);
  b.resolve();
  await turn();
  tick(0);
  assert.equal(root.hidden, true);
});
