// Tests for the address's #m=… with the view (js/map/core/maphash.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapHash, readMapHash } from "../js/map/core/maphash.js";

test("maphash: a map's id and the view, as zoom/lat/lng", () => {
  assert.equal(mapHash("01abc", { center: [-83.555212345, 41.6639123], zoom: 11.23456 }), "#m=01abc&at=11.23/41.66391/-83.55521");
  assert.equal(mapHash("01abc"), "#m=01abc");
  assert.equal(mapHash(null, { center: [0, 0], zoom: 1 }), "");
});

test("maphash: read back; old links without a view; a bad view left out", () => {
  assert.deepEqual(readMapHash("#m=01abc&at=11.23/41.66391/-83.55521"), { id: "01abc", view: { center: [-83.55521, 41.66391], zoom: 11.23 } });
  assert.deepEqual(readMapHash("#m=01abc"), { id: "01abc" });
  assert.deepEqual(readMapHash("#m=01abc&at=11/200/0"), { id: "01abc" });
  assert.deepEqual(readMapHash("#m=01abc&at=nope"), { id: "01abc" });
  assert.equal(readMapHash("#map=xyz"), null);
  assert.equal(readMapHash(""), null);
});
