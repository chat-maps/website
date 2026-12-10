import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boundaryOf, neighbourCandidates } from "../js/core/boundaries.js";
import { idIndex } from "../tools/boundaries.mjs";

// The boundary file (issue #67) from test/fixtures, with byte ranges: Square
// (r1) and East (r4) share a border, inside Région (r3).
const fgbFile = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;
const files = { "boundaries.fgb": new Uint8Array(readFileSync(fgbFile)), "boundaries.ids": idIndex(fgbFile) };
const served = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const opts = { fetch: served, base: "http://test/" };

test("a place's feature by id: its outline and what's around it", async () => {
  const f = await boundaryOf("r1", opts);
  assert.equal(f.properties.name, "Square");
  assert.deepEqual(JSON.parse(f.properties.neighbours), ["r4"]);
  assert.equal(await boundaryOf("r999", opts), null);
});

test("routes cut by the edge are offered the area's neighbours, from the boundary file, not those already in it", async () => {
  const c = await neighbourCandidates([{ osm: "r1" }], opts);
  assert.deepEqual(c.map((x) => [x.osm, x.name, x.kind]), [["r4", "East", "admin"]]);
  assert.deepEqual(c[0].bbox, [1, 0, 2, 1]);
  assert.equal(c[0].geometry.type, "Polygon");
  assert.deepEqual(await neighbourCandidates([{ osm: "r1" }, { osm: "r4" }], opts), []);
  // A place the file hasn't got (a town known only as a point): look them up as before.
  assert.equal(await neighbourCandidates([{ osm: "n5" }], opts), null);
});
