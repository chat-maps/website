// tools/place-parts.mjs: the parts of places as place index rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DuckDBInstance } from "@duckdb/node-api";
import { insertParts } from "../tools/place-parts.mjs";

const box = (w, s, e, n) => `ST_GeomFromText('POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))')`;

test("parts are places too, in their town's context; numbered units and parts named as their town aren't", async () => {
  const db = await (await DuckDBInstance.create(":memory:")).connect();
  await db.run("LOAD spatial");
  const run = (s) => db.run(s);
  await run(`CREATE TABLE out (osm VARCHAR, name VARCHAR, name_en VARCHAR, kind VARCHAR, region VARCHAR, country VARCHAR, population BIGINT, qrank BIGINT, w DOUBLE, s DOUBLE, e DOUBLE, n DOUBLE, town VARCHAR)`);
  await run(`INSERT INTO out VALUES
    ('r1', 'Toronto', NULL, 'city', 'Ontario', 'Canada', 2700000, 100, 0, 0, 4, 4, NULL),
    ('r2', 'Ontario', NULL, 'region', NULL, 'Canada', NULL, NULL, 0, 0, 9, 9, NULL),
    ('r3', 'Rural County', NULL, 'county', 'Ontario', 'Canada', NULL, NULL, 5, 5, 9, 9, NULL),
    ('r4', 'Lake Township', NULL, 'locality', 'Ontario', 'Canada', NULL, NULL, 0, 0, 2, 2, NULL)`);
  await run(`CREATE TABLE bsub (osm VARCHAR, name VARCHAR, name_en VARCHAR, kind VARCHAR, admin_level INTEGER, wikidata VARCHAR, population BIGINT, qrank BIGINT, g GEOMETRY, area DOUBLE, sset VARCHAR)`);
  await run(`INSERT INTO bsub VALUES
    ('r10', 'North York', NULL, 'district', 8, NULL, NULL, NULL, ${box(0, 2, 4, 4)}, 8, 'L8'),
    ('r11', 'Leslieville', NULL, 'neighbourhood', 10, NULL, NULL, NULL, ${box(3, 0, 4, 1)}, 1, 'L10'),
    ('r12', 'RW 01', NULL, 'district', 10, NULL, NULL, NULL, ${box(1, 1, 2, 2)}, 1, 'L10'),
    ('r13', 'Toronto', NULL, 'district', 9, NULL, NULL, NULL, ${box(0, 0, 4, 4)}, 16, 'L9'),
    ('r14', 'Townland', NULL, 'district', 10, NULL, NULL, NULL, ${box(6, 6, 7, 7)}, 1, 'L10'),
    ('r15', 'RW 03 Kelurahan Sukamaju', NULL, 'district', 10, NULL, NULL, NULL, ${box(1, 1, 2, 2)}, 1, 'L10'),
    ('r16', 'Logan Square', NULL, 'district', 10, NULL, NULL, NULL, ${box(1, 1, 2, 2)}, 1, 'L10'),
    ('r17', 'Dusun Ilir', NULL, 'district', 10, NULL, NULL, NULL, ${box(6, 6, 7, 7)}, 1, 'L10')`);
  await run(`CREATE TABLE bparents (osm VARCHAR, parents VARCHAR)`);
  await run(`INSERT INTO bparents VALUES
    ('r10', '["r13","r1","r2"]'), ('r11', '["r13","r1","r2"]'), ('r12', '["r13","r1","r2"]'), ('r13', '["r1","r2"]'), ('r14', '["r3","r2"]'),
    ('r15', '["r13","r1","r2"]'), ('r17', '["r3","r2"]'),
    -- In a historic township inside the city: the city is its town.
    ('r16', '["r4","r1","r2"]')`);
  const rows = async () => (await db.runAndReadAll(`SELECT osm, name, kind, town, region, country, w, n FROM out WHERE osm IN (SELECT osm FROM bsub) ORDER BY osm`)).getRowObjectsJson();
  await insertParts({ run });
  const want = [
    { osm: "r10", name: "North York", kind: "district", town: "Toronto", region: "Ontario", country: "Canada", w: 0, n: 4 },
    { osm: "r11", name: "Leslieville", kind: "neighbourhood", town: "Toronto", region: "Ontario", country: "Canada", w: 3, n: 1 },
    { osm: "r14", name: "Townland", kind: "district", town: null, region: "Ontario", country: "Canada", w: 6, n: 7 },
    { osm: "r16", name: "Logan Square", kind: "district", town: "Toronto", region: "Ontario", country: "Canada", w: 1, n: 2 },
    { osm: "r17", name: "Dusun Ilir", kind: "district", town: null, region: "Ontario", country: "Canada", w: 6, n: 7 },
  ];
  assert.deepEqual(await rows(), want);
  // Again (a rerun on a build's tables): the same rows, not twice.
  await insertParts({ run });
  assert.deepEqual(await rows(), want);
});
