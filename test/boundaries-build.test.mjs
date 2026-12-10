// tools/boundaries.mjs on a tiny place build: places, destinations, and the
// parts of places (districts, neighbourhoods) kept apart from them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { writeBoundaries } from "../tools/boundaries.mjs";
import { readHeader, readFeature, featureOffsets } from "../js/core/fgb.js";

const box = (w, s, e, n) => `ST_GeomFromText('POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))')`;

test("the boundary file has districts and neighbourhoods, with parents and neighbours of their own; places' are unchanged", async () => {
  const db = await (await DuckDBInstance.create(":memory:")).connect();
  await db.run("LOAD spatial");
  const run = (s) => db.run(s);
  // Places: Town (r1) and Other (r2), side by side.
  await run(`CREATE TABLE b (oid BIGINT, name VARCHAR, name_en VARCHAR, kind VARCHAR, boundary VARCHAR, lvl INTEGER, wikidata VARCHAR, population BIGINT, node_wikidata VARCHAR, g GEOMETRY)`);
  await run(`INSERT INTO b VALUES
    (1, 'Town', NULL, 'city', 'administrative', 8, 'Q1', 1000, NULL, ${box(0, 0, 4, 4)}),
    (2, 'Other', NULL, 'town', 'administrative', 8, NULL, 500, NULL, ${box(4, 0, 8, 4)})`);
  await run(`CREATE TABLE q AS SELECT 'Q1' AS wikidata, 20 AS qrank`);
  // A park in Old Quarter.
  await run(`CREATE TABLE dk AS SELECT 'w20' AS osm, 'Park' AS name, NULL::VARCHAR AS name_en, 'park' AS kind, NULL::VARCHAR AS wikidata, NULL::INTEGER AS qrank, '{"leisure":"park","name":"Park"}' AS tags, ${box(0.8, 0.8, 1.2, 1.2)} AS g`);
  // Every relation: the places, their parts, and some that aren't parts.
  await run(`CREATE TABLE rels (oid BIGINT, name VARCHAR, name_en VARCHAR, lvl INTEGER, boundary VARCHAR, place VARCHAR, population BIGINT, wikidata VARCHAR, tags VARCHAR)`);
  await run(`INSERT INTO rels VALUES
    (1, 'Town', NULL, 8, 'administrative', 'city', 1000, 'Q1', '{"name":"Town","name:fr":"Ville","ISO3166-2":"XX-T"}'),
    (2, 'Other', NULL, 8, 'administrative', 'town', 500, NULL, NULL),
    (10, 'West', NULL, 9, 'administrative', NULL, NULL, NULL, NULL),
    (11, 'East', NULL, 9, 'administrative', NULL, NULL, NULL, NULL),
    (12, 'Old Quarter', NULL, 10, 'administrative', 'quarter', NULL, NULL, NULL),
    (13, 'Beach', NULL, NULL, 'place', 'suburb', NULL, NULL, NULL),
    (14, 'Other', NULL, NULL, 'place', 'town', NULL, NULL, NULL),
    (15, NULL, NULL, 9, 'administrative', NULL, NULL, NULL, NULL),
    (16, 'Far', NULL, 9, 'administrative', NULL, NULL, NULL, NULL),
    (30, 'Isle', NULL, 3, 'administrative', NULL, NULL, NULL, '{"name":"Isle","ISO3166-1":"XI"}')`);
  // Town's label node (900) and East's admin_centre (901): place nodes.
  await run(`ALTER TABLE rels ADD COLUMN label BIGINT`);
  await run(`ALTER TABLE rels ADD COLUMN centre BIGINT`);
  await run(`UPDATE rels SET label = 900 WHERE oid = 1`);
  await run(`UPDATE rels SET centre = 901 WHERE oid = 11`);
  await run(`CREATE TABLE pts AS SELECT * FROM (VALUES (900, 'Town', ST_Point(1, 3)), (901, 'East', ST_Point(3, 1))) t(oid, name, g)`);
  await run(`CREATE TABLE shape AS SELECT * FROM (VALUES
    (1, ${box(0, 0, 4, 4)}), (2, ${box(4, 0, 8, 4)}),
    (10, ${box(0, 0, 2, 4)}), (11, ${box(2, 0, 4, 4)}), (12, ${box(0.5, 0.5, 1.5, 1.5)}),
    (13, ${box(6, 1, 7, 2)}), (14, ${box(4, 0, 8, 4)}), (15, ${box(1, 1, 2, 2)}), (16, ${box(4, 0, 6, 4)}), (30, ${box(4, 0, 9, 4)})
  ) t(oid, g)`);

  // The ways they're drawn with: West and East share way 100 (their
  // border); the rest share none, so are compared by outline.
  await run(`CREATE TABLE members AS SELECT * FROM (VALUES (10, 100, 'outer'), (10, 101, 'outer'), (11, 100, 'outer'), (11, 102, 'outer'), (1, 103, 'outer'), (2, 104, 'outer')) t(oid, wid, role)`);

  const dir = mkdtempSync(join(tmpdir(), "bnd-"));
  try {
    const { fgb } = await writeBoundaries({ run, all: async (s) => (await db.runAndReadAll(s)).getRowObjectsJson(), step: () => {}, outDir: dir });
    const bytes = new Uint8Array(readFileSync(fgb));
    const header = readHeader(bytes);
    const read = (o, l) => bytes.subarray(o, o + l);
    const f = Object.fromEntries([...featureOffsets(read, bytes.length)].map(({ id, offset, length }) => [id, readFeature(read(offset, length), header).properties]));
    const list = (id, k) => JSON.parse(f[id][k]);

    // Parts: admin levels below the places, and places drawn as areas; not
    // a settlement's boundary=place, nor one without a name.
    assert.deepEqual(Object.keys(f).sort(), ["r1", "r10", "r11", "r12", "r13", "r16", "r2", "r30", "w20"]);
    assert.equal(f.r10.kind, "district");
    assert.equal(f.r12.kind, "quarter");
    assert.equal(f.r13.kind, "suburb");
    assert.equal(f.r12.admin_level, 10);

    // Every OSM tag, as JSON; {} where there are none.
    assert.deepEqual(JSON.parse(f.r1.tags), { name: "Town", "name:fr": "Ville", "ISO3166-2": "XX-T" });
    assert.deepEqual(JSON.parse(f.w20.tags), { leisure: "park", name: "Park" });
    assert.deepEqual(JSON.parse(f.r16.tags), {});

    // Places: parents, neighbours and the park's parents as without parts.
    assert.deepEqual(list("r1", "neighbours"), ["r2"]);
    assert.deepEqual(list("w20", "parents"), ["r1"]);
    // A town's children: its places and outermost parts.
    assert.deepEqual(list("r1", "children").sort(), ["r10", "r11", "w20"]);
    assert.deepEqual(list("r2", "children").sort(), ["r13", "r16"]);

    // Parts: parents among places and parts, nearest first; neighbours in their own set.
    assert.deepEqual(list("r12", "parents"), ["r10", "r1"]);
    assert.deepEqual(list("r10", "children"), ["r12"]);
    assert.deepEqual(list("r10", "neighbours"), ["r11"]);
    assert.deepEqual(list("r11", "neighbours"), ["r10", "r16"]);
    assert.deepEqual(list("r13", "neighbours"), []);

    // A boundary with a country code that the place index leaves out: a
    // parent of the places inside it.
    assert.equal(f.r30.kind, "country");
    assert.equal(f.r30.admin_level, 3);
    assert.equal(JSON.parse(f.r30.tags)["ISO3166-1"], "XI");
    assert.deepEqual(list("r2", "parents"), ["r30"]);
    assert.deepEqual(list("r30", "children"), ["r2"]);

    // A town's sets of parts, two or more to a set: Town's level-9 districts
    // cover it; its one quarter and Other's lone parts make no set.
    // Each part with its name, a point (East's admin_centre; West has none:
    // a point inside it) and its area (4° × 2° at about 2° north).
    const part = (id, name, lon, lat) => ({ id, name, name_en: null, lon, lat, km2: 99075.61 });
    assert.deepEqual(list("r1", "sets"), [{ set: "L9", kind: "district", count: 2, coverage: 1, ids: ["r10", "r11"], parts: [part("r10", "West", 1, 2), part("r11", "East", 3, 1)] }]);
    // Label points, from OSM's label (or admin_centre) node; none without one.
    assert.deepEqual([f.r1.label_lon, f.r1.label_lat], [1, 3]);
    assert.deepEqual([f.r11.label_lon, f.r11.label_lat], [3, 1]);
    assert.equal(f.r2.label_lon, undefined);
    assert.deepEqual(list("r2", "sets"), []);
    assert.deepEqual(list("r10", "sets"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
