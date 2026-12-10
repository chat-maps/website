import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readHeader, readFeature, featureOffsets, indexBytes } from "../js/core/fgb.js";
import { boundaryIndex } from "../tools/boundaries.mjs";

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
  assert.equal(h.count, 9);
  assert.equal(indexBytes(4, 16), 5 * 40);
  assert.deepEqual(readHeader(bytes.subarray(0, 20)).need > 20, true);
});

test("each feature's bytes, by id, read as the FlatGeobuf library reads the whole file", async () => {
  const h = readHeader(bytes);
  const mine = Object.fromEntries([...featureOffsets(read, bytes.length)].map(({ id, offset, length }) => [id, readFeature(read(offset, length), h)]));
  const theirs = [];
  for await (const f of flatgeobuf.deserialize(bytes)) theirs.push(f);
  assert.equal(theirs.length, 9);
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

test("the id index: sorted lines in pages; each page's first id in the pointer; every feature's bytes", () => {
  const { pointer, idx } = boundaryIndex(file, { pageBytes: 64 });
  assert.match(pointer.version, /^[0-9a-f]{16}$/);
  assert.equal(pointer.fgb, `boundaries-${pointer.version}.fgb`);
  assert.equal(pointer.idx, `boundaries-${pointer.version}.idx`);
  assert.equal(pointer.count, 9);
  assert.equal(pointer.featuresStart, readHeader(bytes).featuresStart);
  assert.equal(pointer.idxBytes, idx.length);
  const lines = new TextDecoder().decode(idx).trim().split("\n").map((l) => l.split("\t"));
  const ids = lines.map(([id]) => id);
  assert.deepEqual(ids, [...ids].sort(), "sorted by id");
  assert.ok(pointer.pages.length > 1, "more than one page");
  for (const [k, [first, at]] of pointer.pages.entries()) {
    const end = k + 1 < pointer.pages.length ? pointer.pages[k + 1][1] : idx.length;
    assert.ok(end - at <= 64);
    assert.equal(new TextDecoder().decode(idx.subarray(at, end)).split("\t")[0], first);
  }
  const h = readHeader(bytes);
  for (const [id, offset, length] of lines) assert.equal(readFeature(read(+offset, +length), h).properties.osm, id);
  // The same file, the same version; another file, another.
  assert.equal(boundaryIndex(file).pointer.version, pointer.version);
});
