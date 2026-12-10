import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { idIndex } from "../tools/boundaries.mjs";
import { placement, touches, shareInside, areaOf } from "../js/core/adjoin.js";

// test/fixtures/boundaries-sample.fgb, served with byte ranges. Square (r1,
// 0..1) and East (r4, 1..2) are neighbours in Region (r3, -1..3 × -1..2);
// Lake Park (w6) is in East; West (r9) and Township (r10, north of West with
// a gap) are in County (r8, -1..0); Far Reserve (w7) is in Township.
const fgbFile = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;
const files = { "boundaries.fgb": new Uint8Array(readFileSync(fgbFile)), "boundaries.ids": idIndex(fgbFile) };
const fetch = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const at = (osm, places) => placement({ osm }, places.map((p) => ({ osm: p })), { fetch, base: "http://b.test/" });
const sq = (w, s, e, n) => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });

test("touches: overlapping, sharing an edge, within the tolerance; not farther", () => {
  assert.ok(touches(sq(0, 0, 1, 1), sq(0.5, 0.5, 2, 2)));
  assert.ok(touches(sq(0, 0, 1, 1), sq(1, 0, 2, 1)));
  assert.ok(touches(sq(0, 0, 1, 1), sq(1.0003, 0.2, 2, 0.8)));
  assert.ok(touches(sq(0, 0, 1, 1), sq(0.2, 0.2, 0.3, 0.3)), "one inside the other");
  assert.ok(!touches(sq(0, 0, 1, 1), sq(1.01, 0, 2, 1)));
  assert.ok(!touches(sq(0, 0, 1, 1), sq(5, 5, 6, 6)));
});

test("shareInside and areaOf", () => {
  assert.equal(shareInside(sq(0.1, 0.1, 0.2, 0.2), [sq(0, 0, 1, 1)]), 1);
  const half = shareInside(sq(0, 0, 1, 1), [sq(0, 0, 0.5, 1)]);
  assert.ok(half > 0.4 && half < 0.6, String(half));
  assert.ok(Math.abs(areaOf(sq(0, 0, 1, 1)) - 1) < 1e-4);
  assert.ok(Math.abs(areaOf({ type: "Polygon", coordinates: [sq(0, 0, 1, 1).coordinates[0], sq(0.2, 0.2, 0.4, 0.4).coordinates[0]] }) - 0.96) < 1e-3, "less its hole");
});

test("a place inside the area, or touching it", async () => {
  assert.deepEqual(await at("w2", ["r1"]), { where: "inside" });
  assert.deepEqual(await at("r4", ["r1"]), { where: "touching" });
  assert.deepEqual(await at("r1", ["r4"]), { where: "touching" });
});

test("apart: the place next to the area that holds it; the region holding both is too big", async () => {
  const p = await at("w6", ["r1"]);
  assert.equal(p.where, "apart");
  assert.equal(p.bridge.osm, "r4");
  assert.equal(p.bridge.name, "East");
  assert.equal(p.bridge.geometry.type, "Polygon");
  assert.equal(p.container, null);
});

test("apart: the smallest place holding both, when nothing next to the area holds it", async () => {
  const p = await at("w7", ["r9"]);
  assert.equal(p.where, "apart");
  assert.equal(p.bridge, null, "Township holds it but doesn't touch West");
  assert.equal(p.container.osm, "r8");
  assert.equal(p.container.name, "County");
  assert.deepEqual(p.container.bbox, [-1, -0.5, 0, 2]);
});

test("a place the boundary file hasn't got: null (added as before)", async () => {
  assert.equal(await at("r999", ["r1"]), null);
  assert.equal(await at("w6", ["r999"]), null);
});
