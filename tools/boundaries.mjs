// The boundary file (issue #67): the polygons of the places in the place
// index that have one, for the app's outlines and for anyone else.
//
//   boundaries.json   the pointer: which files make up the current build
//                     (named by the features' SHA-256, so a reader never
//                     mixes two builds), and the id index's pages.
//   boundaries-<hash>.fgb
//                     FlatGeobuf with its spatial index, one feature per place:
//                     osm ("r123", "w456": the place index's ids), name,
//                     name_en, kind, admin_level, wikidata, population,
//                     qrank, tags (every OSM tag, as a JSON object:
//                     ISO3166-1 for a country, name:fr…), and JSON lists of ids: parents (the places
//                     around it, nearest first), children (the places whose
//                     nearest parent it is) and neighbours (places of its
//                     admin level it shares a stretch of border with); for
//                     towns, sets (their parts by set: [{set: "L9" or
//                     "place", kind, count, coverage: the share of the town
//                     they cover, ids}]).
//                     Also districts, wards and neighbourhoods (below).
//                     Polygons simplified to about 10 m, each on its own.
//   boundaries-<hash>.idx
//                     the id index: a line per feature, "<osm>\t<offset>\t<length>",
//                     sorted by osm id (as strings), cut into pages of about
//                     16 KB. The pointer lists each page's first id and where
//                     it starts, so finding a feature is one read of a page.
//
// Built from the place build's tables (tools/build-places-osm.mjs): b, the
// admin places and settlements, dk, the destinations, and from rels and
// shape, the parts of places that aren't places themselves (issue #4):
// districts, wards and neighbourhoods; members, the ways they're drawn
// with, for neighbours. ODbL, © OpenStreetMap contributors.
//
// Parts are kept apart from places: a place's parents and neighbours are
// places only, as without them; a part's parents are places and bigger
// parts, and its neighbours parts of its own set (admin level, or the
// places drawn as areas). A city's children are its places and its
// outermost parts.

import { openSync, readSync, closeSync, statSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { featureOffsets, readHeader } from "../js/core/fgb.js";

/** About 10 m, in degrees. */
export const TOLERANCE = 0.0001;

// A part's kind: its place tag if one of these, else "district" (an admin
// boundary: Toronto's wards and neighbourhoods) or "neighbourhood".
// The places that get sets of parts.
const SET_TOWNS = "['megacity', 'city', 'town', 'village', 'municipality', 'localadmin', 'locality']";

const PART_PLACES = "['borough', 'suburb', 'quarter', 'neighbourhood', 'ward']";

export async function writeBoundaries({ run, all, step, outDir }) {
  step("boundaries: gathering…");
  // Also the admin boundaries with a country code (ISO 3166-1) that the place
  // index leaves out, as parents of the places inside them (issue #7: a
  // shop's or a map's country): Hong Kong's and Åland's level 3, which share
  // their place node with the level 4 the index keeps, and Western Sahara,
  // with no level.
  await run(`
CREATE OR REPLACE TABLE biso AS
SELECT r.oid, r.name, r.name_en, r.lvl, r.wikidata, r.population, r.tags, s.g
FROM rels r JOIN shape s USING (oid)
WHERE r.boundary = 'administrative' AND r.name IS NOT NULL AND r.oid NOT IN (SELECT oid FROM b)
  AND (r.tags->>'ISO3166-1' IS NOT NULL OR r.tags->>'ISO3166-1:alpha2' IS NOT NULL)
  AND ST_GeometryType(s.g) IN ('POLYGON', 'MULTIPOLYGON') AND NOT ST_IsEmpty(s.g)`);
  await run(`
CREATE OR REPLACE TABLE bnd AS
SELECT 'r' || b.oid AS osm, b.name, b.name_en, b.kind, CASE WHEN b.boundary = 'administrative' THEN b.lvl END AS admin_level, b.wikidata,
  b.population, greatest(q.qrank, qn.qrank) AS qrank, r.tags, b.g, ST_Area(b.g) AS area
FROM b LEFT JOIN q USING (wikidata) LEFT JOIN q qn ON qn.wikidata = b.node_wikidata LEFT JOIN rels r ON r.oid = b.oid
UNION ALL
SELECT 'r' || i.oid, i.name, i.name_en, 'country', i.lvl, i.wikidata, i.population, q.qrank, i.tags, i.g, ST_Area(i.g)
FROM biso i LEFT JOIN q USING (wikidata)
UNION ALL
SELECT osm, name, name_en, kind, NULL, wikidata, NULL, qrank, tags, g, ST_Area(g) FROM dk`);

  // Parts of places: admin boundaries below the place index's (levels 9 and
  // up, and level 7-8 neighbourhoods it leaves out), and neighbourhoods,
  // suburbs and quarters drawn as areas, with a name. Not settlements (a
  // boundary=place round a town the index has by its admin boundary).
  step("boundaries: gathering districts and neighbourhoods…");
  await run(`
CREATE OR REPLACE TABLE bsub AS
SELECT 'r' || r.oid AS osm, r.name, r.name_en,
  CASE WHEN list_contains(${PART_PLACES}, r.place) THEN r.place WHEN r.boundary = 'administrative' THEN 'district' ELSE 'neighbourhood' END AS kind,
  CASE WHEN r.boundary = 'administrative' THEN r.lvl END AS admin_level, r.wikidata, r.population, q.qrank, r.tags, s.g, ST_Area(s.g) AS area,
  -- Its set, for neighbours: an admin level, or the places drawn as areas.
  CASE WHEN r.boundary = 'administrative' THEN 'L' || r.lvl ELSE 'place' END AS sset
FROM rels r JOIN shape s USING (oid) LEFT JOIN q USING (wikidata)
WHERE r.name IS NOT NULL AND r.oid NOT IN (SELECT oid FROM b) AND r.oid NOT IN (SELECT oid FROM biso) AND 'r' || r.oid NOT IN (SELECT osm FROM dk)
  AND ST_GeometryType(s.g) IN ('POLYGON', 'MULTIPOLYGON') AND NOT ST_IsEmpty(s.g)
  AND ((r.boundary = 'administrative' AND r.lvl >= 7)
    OR (r.boundary IN ('place', 'neighbourhood', 'neighborhood') AND (r.place IS NULL OR list_contains(${PART_PLACES}, r.place)))
    OR list_contains(${PART_PLACES}, r.place))`);

  // A place's parents: the admin places and settlements around a point inside
  // it, bigger than it, nearest (smallest) first; a part's, the places and
  // parts. Big outlines are cut into pieces first, as for regions in the
  // place build.
  step("boundaries: finding parents…");
  await run(`
CREATE OR REPLACE TABLE bpieces AS
-- A piece's id: its place's and its number among the place's pieces
-- (row_number() over the whole table would run on one core).
SELECT osm || ':' || generate_subscripts(ps, 1) AS pid, osm, area, lvl, part, unnest(ps) AS g FROM (
  SELECT osm, area, lvl, part, CASE WHEN ST_NPoints(g) > 4096 THEN list_transform(ST_Dump(ST_Subdivide(g, 4096)), lambda d: d.geom) ELSE [g] END AS ps
  FROM (SELECT 'r' || oid AS osm, ST_Area(g) AS area, CASE WHEN boundary = 'administrative' THEN 'L' || lvl END AS lvl, false AS part, g FROM b
        UNION ALL SELECT 'r' || oid, ST_Area(g), 'L' || lvl, false, g FROM biso
        UNION ALL SELECT osm, area, sset, true, g FROM bsub))`);
  // The spatial test alone, into a table of its own: with any other
  // condition in the join, DuckDB joins on that instead of its spatial
  // index (hours, not a minute).
  await run(`
CREATE OR REPLACE TABLE bhits AS
SELECT i.osm, i.area AS own, i.part AS ipart, p.osm AS parent, p.area, p.part
FROM (SELECT osm, area, false AS part, ST_PointOnSurface(g) AS pt FROM bnd UNION ALL SELECT osm, area, true, ST_PointOnSurface(g) FROM bsub) i
  JOIN bpieces p ON ST_Intersects(p.g, i.pt)`);
  await run(`
CREATE OR REPLACE TABLE bparents AS
SELECT osm, to_json(list(parent ORDER BY area, parent))::VARCHAR AS parents
FROM (SELECT DISTINCT osm, parent, area FROM bhits WHERE parent <> osm AND area > own AND (ipart OR NOT part)) GROUP BY 1`);
  await run(`DROP TABLE bhits`);
  // Children: the places whose nearest parent it is.
  await run(`
CREATE OR REPLACE TABLE bchildren AS
SELECT parents->>0 AS osm, to_json(list(osm ORDER BY osm))::VARCHAR AS children FROM bparents GROUP BY 1`);
  // Label points, from OSM: where the relation's label node is (its
  // role=label member), else its admin_centre's (a town hall, a place node).
  // Chicago's is in the Loop, Toronto's at City Hall. Most such nodes are
  // place nodes (pts); the rest aren't in the data, and the place has none.
  await run(`
CREATE OR REPLACE TABLE blabel AS
SELECT 'r' || r.oid AS osm, coalesce(l.g, c.g) AS pt
FROM rels r LEFT JOIN pts l ON l.oid = r.label LEFT JOIN pts c ON c.oid = r.centre
WHERE l.oid IS NOT NULL OR c.oid IS NOT NULL`);
  // A town's sets of parts (issue #4): for each set (an admin level, or the
  // places drawn as areas), the parts inside it whatever their nearest parent
  // (Toronto's wards cut across its former cities, so its children mix both),
  // their usual kind, and how much of the town they cover (a few scattered
  // fragments shouldn't be offered as a way to split it). Sets of two or more.
  // With each part's name (OSM's), a point for it (its label point, else a
  // point inside its outline) and its area in km² (approximate), so a set
  // can be shown, grouped and named from the town's feature alone. (Worked
  // out once a part, into a table: with the outlines in the join, 49 s, not 3.)
  await run(`
CREATE OR REPLACE TABLE bpart AS
SELECT s.osm, coalesce(l.pt, ST_PointOnSurface(s.g)) AS pt, round(s.area * 12392.0 * cos(radians(ST_Y(ST_Centroid(s.g)))), 2) AS km2
FROM bsub s LEFT JOIN blabel l USING (osm)`);
  await run(`
CREATE OR REPLACE TABLE bsets AS
SELECT osm, to_json(list({set: sset, kind: kind, count: n, coverage: coverage, ids: ids, parts: parts} ORDER BY sset))::VARCHAR AS sets
FROM (
  SELECT t.osm, s.sset, mode(s.kind) AS kind, count(*) AS n, least(1, round(sum(s.area) / any_value(t.area), 2)) AS coverage,
    list(s.osm ORDER BY s.osm) AS ids,
    list({id: s.osm, name: s.name, name_en: s.name_en, lon: round(ST_X(s.pt), 5), lat: round(ST_Y(s.pt), 5), km2: s.km2} ORDER BY s.osm) AS parts
  FROM bparents bp
    JOIN (SELECT s.osm, s.sset, s.kind, s.area, s.name, s.name_en, p.pt, p.km2 FROM bsub s JOIN bpart p USING (osm)) s USING (osm),
    unnest(cast(bp.parents AS VARCHAR[])) u(par)
    JOIN bnd t ON t.osm = u.par
  WHERE list_contains(${SET_TOWNS}, t.kind)
  GROUP BY t.osm, s.sset HAVING count(*) >= 2)
GROUP BY osm`);
  await run(`DROP TABLE bpart`);

  // Neighbours: admin places of the same level whose borders meet along a
  // stretch (a line, not a corner point). Mostly from the ways the
  // relations share: neighbours in OSM are usually drawn with the same ways
  // (seconds, where comparing outlines took eight minutes). Only places that
  // share no way with any of their set are compared by outline (on the
  // unsimplified shapes, against all of their set): those drawn apart from
  // their neighbours. A pair drawn apart where both have other neighbours
  // through shared ways is missed (0.14% of pairs in the December 2026 build).
  // (Places and parts apart: a part of Toronto isn't Mississauga's neighbour.)
  step("boundaries: finding neighbours…");
  await run(`CREATE OR REPLACE TABLE bset AS SELECT DISTINCT osm, lvl, part FROM bpieces WHERE lvl IS NOT NULL`);
  await run(`
CREATE OR REPLACE TABLE bnear AS
SELECT DISTINCT least(x.osm, y.osm) AS osm, greatest(x.osm, y.osm) AS other
FROM members mx JOIN members my ON mx.wid = my.wid AND mx.oid <> my.oid
  JOIN bset x ON x.osm = 'r' || mx.oid JOIN bset y ON y.osm = 'r' || my.oid AND x.lvl = y.lvl AND x.part = y.part`);
  await run(`CREATE OR REPLACE TABLE blone AS SELECT osm FROM bset ANTI JOIN (SELECT osm FROM bnear UNION SELECT other FROM bnear) USING (osm)`);
  // A set at a time: the set kept out of the join, as above.
  for (const { lvl, part } of await all(`SELECT DISTINCT lvl, part FROM bset ORDER BY 2, 1`)) {
    const these = `(SELECT pid, osm, g FROM bpieces WHERE lvl = '${String(lvl).replace(/'/g, "")}' AND ${part ? "" : "NOT "}part)`;
    await run(`
CREATE OR REPLACE TABLE bpairs AS
SELECT x.pid AS a, y.pid AS b
FROM (SELECT * FROM ${these} WHERE osm IN (SELECT osm FROM blone)) x JOIN ${these} y ON ST_Intersects(x.g, y.g)`);
    // (Piece ids only: with both pieces' outlines, level 6's pairs filled the disk.)
    await run(`
INSERT INTO bnear
SELECT DISTINCT least(x.osm, y.osm), greatest(x.osm, y.osm) FROM bpairs JOIN bpieces x ON x.pid = a JOIN bpieces y ON y.pid = b
WHERE x.osm <> y.osm AND ST_Dimension(ST_Intersection(x.g, y.g)) >= 1`);
  }
  await run(`DROP TABLE IF EXISTS bpairs; DROP TABLE bset; DROP TABLE blone; DROP TABLE biso`);
  await run(`
CREATE OR REPLACE TABLE bneighbours AS
SELECT osm, to_json(list(DISTINCT other ORDER BY other))::VARCHAR AS neighbours
FROM (SELECT osm, other FROM bnear UNION ALL SELECT other, osm FROM bnear) GROUP BY 1`);

  step("boundaries: simplifying and writing…");
  await run(`SET geometry_always_xy = true`); // lon, lat, as DuckDB keeps them
  const fgb = join(outDir, "boundaries.fgb");
  rmSync(fgb, { force: true });
  // (Straight into the COPY: DuckDB simplifies on every core even so, and a
  // table of the simplified outlines first filled the disk.) Simplified by
  // Douglas-Peucker, 7 times faster than ST_SimplifyPreserveTopology for as
  // many points; an outline it shrinks to nothing (0.7%, all tiny) is kept
  // whole, and one it makes invalid (none in a 5% sample) is simplified the
  // slow way.
  await run(`
COPY (
  SELECT osm, name, name_en, kind, admin_level, wikidata, population, qrank, coalesce(tags, '{}') AS tags,
    coalesce(p.parents, '[]') AS parents, coalesce(c.children, '[]') AS children, coalesce(n.neighbours, '[]') AS neighbours,
    coalesce(st.sets, '[]') AS sets, round(ST_X(lb.pt), 5) AS label_lon, round(ST_Y(lb.pt), 5) AS label_lat, s AS geom
  FROM (SELECT * EXCLUDE (d), CASE WHEN ST_IsEmpty(d) THEN g WHEN NOT ST_IsValid(d) THEN ST_SimplifyPreserveTopology(g, ${TOLERANCE}) ELSE d END AS s
        FROM (SELECT *, ST_Simplify(g, ${TOLERANCE}) AS d FROM (SELECT * FROM bnd UNION ALL SELECT * EXCLUDE (sset) FROM bsub)))
    LEFT JOIN bparents p USING (osm) LEFT JOIN bchildren c USING (osm) LEFT JOIN bneighbours n USING (osm) LEFT JOIN bsets st USING (osm) LEFT JOIN blabel lb USING (osm)
  WHERE NOT ST_IsEmpty(s)
) TO '${fgb}' WITH (FORMAT GDAL, DRIVER 'FlatGeobuf', SRS 'EPSG:4326', LAYER_CREATION_OPTIONS 'SPATIAL_INDEX=YES')`);

  step("boundaries: id index…");
  const { pointer, idx } = boundaryIndex(fgb);
  writeFileSync(join(outDir, "boundaries.idx"), idx);
  writeFileSync(join(outDir, "boundaries.json"), JSON.stringify(pointer));
  const [{ n, parts }] = await all(`SELECT (SELECT count(*) FROM bnd) AS n, (SELECT count(*) FROM bsub) AS parts`);
  step(`boundaries: ${n} places and ${parts} parts, ${(statSync(fgb).size / 1e9).toFixed(2)} GB (${fgb}), id index ${(idx.length / 1e6).toFixed(1)} MB in ${pointer.pages.length} pages; build ${pointer.version}`);
  return { fgb, pointer };
}

/** Bytes of a page of the id index, at most (a line longer than that has one to itself). */
export const PAGE_BYTES = 16 * 1024;

/**
 * The id index and pointer (boundaries.json) for a FlatGeobuf file whose
 * first column is the osm id: { pointer: { version, fgb, idx, headerBytes
 * (the header, without the spatial index after it), featuresStart, count, idxBytes, pages: [[first id, offset in idx], ...] }, idx: bytes }.
 * The published names carry the version: the features' SHA-256, shortened.
 */
export function boundaryIndex(file, { pageBytes = PAGE_BYTES } = {}) {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  const read = (offset, length) => {
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, offset);
    return new Uint8Array(buf.buffer, buf.byteOffset, length);
  };
  try {
    const hash = createHash("sha256");
    for (let at = 0; at < size; at += 64 << 20) hash.update(read(at, Math.min(64 << 20, size - at)));
    const version = hash.digest("hex").slice(0, 16);
    let header = readHeader(read(0, Math.min(size, 4096)));
    const headerBytes = header.need ?? 12 + Buffer.from(read(8, 4)).readUInt32LE(0);
    if (header.need) header = readHeader(read(0, header.need));
    const rows = [...featureOffsets(read, size)].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const pages = [];
    const lines = [];
    let at = 0, pageStart = -1;
    for (const { id, offset, length } of rows) {
      const line = Buffer.from(`${id}\t${offset}\t${length}\n`);
      if (pageStart < 0 || at + line.length - pageStart > pageBytes) {
        pages.push([id, at]);
        pageStart = at;
      }
      lines.push(line);
      at += line.length;
    }
    const idx = Buffer.concat(lines);
    return {
      pointer: { version, fgb: `boundaries-${version}.fgb`, idx: `boundaries-${version}.idx`, headerBytes, featuresStart: header.featuresStart, count: header.count, idxBytes: idx.length, pages },
      idx: new Uint8Array(idx.buffer, idx.byteOffset, idx.length),
    };
  } finally {
    closeSync(fd);
  }
}
