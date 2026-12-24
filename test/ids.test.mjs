// Tests for js/map/core/ids.js. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { newId, isId, toUuid, idTime } from "../js/map/core/ids.js";

test("ids are 26 lowercase base32 characters and valid UUIDv7s", () => {
  const id = newId();
  assert.match(id, /^[0-9a-z]{26}$/);
  assert.ok(isId(id));
  const u = toUuid(id);
  assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("ids carry their creation time and sort by it", () => {
  const t = Date.UTC(2026, 11, 9, 12, 0, 0);
  assert.equal(idTime(newId(t)), t);
  const ids = [newId(t + 5), newId(t), newId(t + 1000), newId(t + 1)];
  assert.deepEqual([...ids].sort().map(idTime), [t, t + 1, t + 5, t + 1000]);
});

test("random bits differ; fixed random gives a known id", () => {
  assert.notEqual(newId(1), newId(1));
  const zeros = (b) => b.fill(0);
  assert.equal(toUuid(newId(0, zeros)), "00000000-0000-7000-8000-000000000000");
});

test("isId rejects other strings", () => {
  for (const s of ["", "abc", "map=xyz", newId().toUpperCase(), "8" + newId().slice(1), newId().slice(0, 25) + "u", null]) assert.equal(isId(s), false, String(s));
});
