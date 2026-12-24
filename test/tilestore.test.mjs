import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheStore } from "../js/map/core/tilestore.js";

// Minimal Cache Storage: one cache, keyed by URL.
function fakeCaches() {
  const m = new Map();
  const cache = {
    async match(u) { return m.has(u) ? m.get(u).clone() : undefined; },
    async put(u, res) { m.set(u, res); },
    async keys() { return [...m.keys()].map((url) => ({ url })); },
    async delete(req) { return m.delete(req.url); },
  };
  return { m, async open() { return cache; } };
}

test("cacheStore round trip and prune", async () => {
  const caches = fakeCaches();
  const s = cacheStore(caches);
  await s.put("old/tile/1", new Uint8Array([1, 2]));
  await s.put("new/tile/1", new Uint8Array([3]));
  await s.put("new/head", new Uint8Array([4]));
  assert.deepEqual(await s.get("old/tile/1"), new Uint8Array([1, 2]));
  assert.equal(await s.get("new/tile/2"), undefined);
  await s.prune("new");
  assert.equal(await s.get("old/tile/1"), undefined);
  assert.deepEqual(await s.get("new/head"), new Uint8Array([4]));
  assert.equal(cacheStore(null), null);
});
