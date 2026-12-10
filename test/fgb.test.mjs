import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readHeader, readFeature, featureOffsets, indexBytes } from "../js/core/fgb.js";
import { idIndex } from "../tools/boundaries.mjs";
import { open } from "../packages/rangetrie/src/index.js";

// Written by DuckDB's GDAL FlatGeobuf driver, as the boundary build writes
// (a polygon with a hole, a multipolygon, an empty field); see issue #67.
const file = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;
const bytes = new Uint8Array(readFileSync(file));
const read = (o, n) => bytes.subarray(o, o + n);
// (A UMD build that sets globalThis.flatgeobuf, as js/plugins/census reads it.)
await import("../js/vendor/flatgeobuf-geojson.min.js");
const { flatgeobuf } = globalThis;

test("the header: columns in order, the count, where features start", () => {
  const h = readHeader(bytes);
  assert.deepEqual(h.columns.map((c) => c.name), ["osm", "name", "name_en", "kind", "admin_level", "wikidata", "population", "qrank", "parents", "children", "neighbours"]);
  assert.equal(h.count, 4);
  assert.equal(indexBytes(4, 16), 5 * 40);
  assert.deepEqual(readHeader(bytes.subarray(0, 20)).need > 20, true);
});

test("each feature's bytes, by id, read as the FlatGeobuf library reads the whole file", async () => {
  const h = readHeader(bytes);
  const mine = Object.fromEntries([...featureOffsets(read, bytes.length)].map(({ id, offset, length }) => [id, readFeature(read(offset, length), h)]));
  const theirs = [];
  for await (const f of flatgeobuf.deserialize(bytes)) theirs.push(f);
  assert.equal(theirs.length, 4);
  for (const f of theirs) {
    const m = mine[f.properties.osm];
    assert.deepEqual(m.geometry, f.geometry, f.properties.osm);
    for (const [k, v] of Object.entries(f.properties)) assert.equal(m.properties[k], v, `${f.properties.osm} ${k}`);
  }
  assert.equal(mine.r1.geometry.coordinates.length, 2, "the hole kept");
  assert.equal(mine.w2.geometry.type, "MultiPolygon");
  assert.equal(mine.r3.properties.name, "Région à accents");
  assert.equal(mine.w2.properties.admin_level, undefined);
  assert.deepEqual(JSON.parse(mine.w2.properties.parents), ["r1", "r3"]);
});

test("the id index finds each feature's bytes", async () => {
  const ids = idIndex(file);
  const fetch = async (_url, opts = {}) => {
    const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || opts.headers?.range || "");
    const body = m ? ids.subarray(+m[1], +m[2] + 1) : ids;
    return new Response(body, { status: m ? 206 : 200 });
  };
  const index = await open("http://x/boundaries.ids", { fetch });
  const h = readHeader(bytes);
  for (const id of ["r1", "w2", "r3", "r4"]) {
    const rec = (await index.lookup(id)).records.find((r) => r.key === id);
    const [offset, length] = new TextDecoder().decode(rec.data).split(" ").map(Number);
    assert.equal(readFeature(read(offset, length), h).properties.osm, id);
  }
});
