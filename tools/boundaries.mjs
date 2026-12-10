// The boundary file (issue #67): the polygons of the places in the place
// index that have one, for the app's outlines and for anyone else.
//
//   boundaries.fgb    FlatGeobuf with its spatial index, one feature per place:
//                     osm ("r123", "w456": the place index's ids), name,
//                     name_en, kind, admin_level, wikidata, population,
//                     qrank, and JSON lists of ids: parents (the places
//                     around it, nearest first), children (the places whose
//                     nearest parent it is) and neighbours (places of its
//                     admin level it shares a stretch of border with).
//                     Polygons simplified to about 10 m, each on its own.
//   boundaries.ids    rangetrie (packages/rangetrie): each osm id to its
//                     feature's bytes in boundaries.fgb, "<offset> <length>".
//
// Built from the place build's tables (tools/build-places-osm.mjs): b, the
// admin places and settlements, and dk, the destinations. ODbL, ©
// OpenStreetMap contributors.

import { openSync, readSync, closeSync, statSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build } from "../packages/rangetrie/src/build.js";
import { featureOffsets } from "../js/core/fgb.js";

/** About 10 m, in degrees. */
export const TOLERANCE = 0.0001;

export async function writeBoundaries({ run, all, step, outDir }) {
  step("boundaries: gathering…");
  await run(`
CREATE OR REPLACE TABLE bnd AS
SELECT 'r' || oid AS osm, name, name_en, kind, CASE WHEN boundary = 'administrative' THEN lvl END AS admin_level, b.wikidata,
  population, greatest(q.qrank, qn.qrank) AS qrank, g, ST_Area(g) AS area
FROM b LEFT JOIN q USING (wikidata) LEFT JOIN q qn ON qn.wikidata = b.node_wikidata
UNION ALL
SELECT osm, name, name_en, kind, NULL, wikidata, NULL, qrank, g, ST_Area(g) FROM dk`);

  // A place's parents: the admin places and settlements around a point inside
  // it, bigger than it, nearest (smallest) first. Big outlines are cut into
  // pieces first, as for regions in the place build.
  step("boundaries: finding parents…");
  await run(`
CREATE OR REPLACE TABLE bpieces AS
-- A piece's id: its place's and its number among the place's pieces
-- (row_number() over the whole table would run on one core).
SELECT osm || ':' || generate_subscripts(ps, 1) AS pid, osm, area, lvl, unnest(ps) AS g FROM (
  SELECT 'r' || oid AS osm, ST_Area(g) AS area, CASE WHEN boundary = 'administrative' THEN lvl END AS lvl,
    CASE WHEN ST_NPoints(g) > 4096 THEN list_transform(ST_Dump(ST_Subdivide(g, 4096)), lambda d: d.geom) ELSE [g] END AS ps
  FROM b)`);
  // The spatial test alone, into a table of its own: with any other
  // condition in the join, DuckDB joins on that instead of its spatial
  // index (hours, not a minute).
  await run(`
CREATE OR REPLACE TABLE bhits AS
SELECT i.osm, i.area AS own, p.osm AS parent, p.area
FROM (SELECT osm, area, ST_PointOnSurface(g) AS pt FROM bnd) i JOIN bpieces p ON ST_Intersects(p.g, i.pt)`);
  await run(`
CREATE OR REPLACE TABLE bparents AS
SELECT osm, to_json(list(parent ORDER BY area, parent))::VARCHAR AS parents
FROM (SELECT DISTINCT osm, parent, area FROM bhits WHERE parent <> osm AND area > own) GROUP BY 1`);
  await run(`DROP TABLE bhits`);
  // Children: the places whose nearest parent it is.
  await run(`
CREATE OR REPLACE TABLE bchildren AS
SELECT parents->>0 AS osm, to_json(list(osm ORDER BY osm))::VARCHAR AS children FROM bparents GROUP BY 1`);

  // Neighbours: admin places of the same level whose outlines share a stretch
  // of border (a line, not a corner point), on the unsimplified shapes. A
  // level at a time: the level kept out of the join, as above.
  step("boundaries: finding neighbours…");
  await run(`CREATE OR REPLACE TABLE bnear (osm VARCHAR, other VARCHAR)`);
  for (const { lvl } of await all(`SELECT DISTINCT lvl FROM bpieces WHERE lvl IS NOT NULL ORDER BY 1`)) {
    step(`boundaries: neighbours at level ${lvl}…`);
    await run(`
CREATE OR REPLACE TABLE bpairs AS
SELECT x.pid AS a, y.pid AS b
FROM (SELECT pid, g FROM bpieces WHERE lvl = ${Number(lvl)}) x JOIN (SELECT pid, g FROM bpieces WHERE lvl = ${Number(lvl)}) y ON ST_Intersects(x.g, y.g)`);
    // (Piece ids only: with both pieces' outlines, level 6's pairs filled the disk.)
    await run(`
INSERT INTO bnear
SELECT DISTINCT x.osm, y.osm FROM bpairs JOIN bpieces x ON x.pid = a JOIN bpieces y ON y.pid = b
WHERE x.osm < y.osm AND ST_Dimension(ST_Intersection(x.g, y.g)) >= 1`);
  }
  await run(`DROP TABLE IF EXISTS bpairs`);
  await run(`
CREATE OR REPLACE TABLE bneighbours AS
SELECT osm, to_json(list(DISTINCT other ORDER BY other))::VARCHAR AS neighbours
FROM (SELECT osm, other FROM bnear UNION ALL SELECT other, osm FROM bnear) GROUP BY 1`);

  step("boundaries: simplifying and writing…");
  await run(`SET geometry_always_xy = true`); // lon, lat, as DuckDB keeps them
  const fgb = join(outDir, "boundaries.fgb");
  rmSync(fgb, { force: true });
  await run(`
COPY (
  SELECT osm, name, name_en, kind, admin_level, wikidata, population, qrank,
    coalesce(p.parents, '[]') AS parents, coalesce(c.children, '[]') AS children, coalesce(n.neighbours, '[]') AS neighbours, s AS geom
  FROM (SELECT *, ST_SimplifyPreserveTopology(g, ${TOLERANCE}) AS s FROM bnd)
    LEFT JOIN bparents p USING (osm) LEFT JOIN bchildren c USING (osm) LEFT JOIN bneighbours n USING (osm)
  WHERE NOT ST_IsEmpty(s)
) TO '${fgb}' WITH (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326', LAYER_CREATION_OPTIONS 'SPATIAL_INDEX=YES')`);

  step("boundaries: id index…");
  const ids = join(outDir, "boundaries.ids");
  writeFileSync(ids, idIndex(fgb));
  const [{ n }] = await all(`SELECT count(*) AS n FROM bnd`);
  step(`boundaries: ${n} places, ${(statSync(fgb).size / 1e9).toFixed(2)} GB (${fgb}), id index ${(statSync(ids).size / 1e6).toFixed(1)} MB`);
  return { fgb, ids };
}

/** The id index of a FlatGeobuf file whose first column is the osm id. */
export function idIndex(file) {
  const fd = openSync(file, "r");
  const read = (offset, length) => {
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    return new Uint8Array(buf.buffer, buf.byteOffset, length);
  };
  try {
    const rows = [];
    for (const { id, offset, length } of featureOffsets(read, statSync(file).size)) rows.push({ key: id, score: 0, data: `${offset} ${length}` });
    return build(rows, { meta: { file: "boundaries.fgb", data: "<offset> <length>" } });
  } finally {
    closeSync(fd);
  }
}
