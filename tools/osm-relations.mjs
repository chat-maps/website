// Helpers for tools/build-places-osm.mjs: reading relations from the PBF,
// and closing the gaps in a boundary whose rings don't close.

/**
 * The boundary and place relations with a name in an .osm.pbf, read by
 * DuckDB's ST_ReadOSM (spatial extension loaded), into two tables:
 * rels (oid, type, name, name_en, lvl, boundary, place, population, wikidata,
 * label and centre: the label and admin_centre member nodes, tags: every tag
 * as JSON) and members (oid, wid, role: the ways it's drawn with, "outer" or
 * "inner"). `population` turns a population tag's SQL into a number.
 */
export async function readRelations(run, pbf, population) {
  await run(`
CREATE OR REPLACE TEMP TABLE osm_rels AS
SELECT id AS oid, tags, refs, ref_types, ref_roles FROM ST_ReadOSM('${pbf}')
WHERE kind = 'relation' AND tags['name'] IS NOT NULL AND (tags['boundary'] = 'administrative' OR tags['place'] IS NOT NULL)
  AND tags['type'] IN ('boundary', 'multipolygon')`);
  // (An empty role reads as NULL.)
  await run(`
CREATE OR REPLACE TEMP TABLE osm_members AS
SELECT oid, unnest(refs) AS ref, unnest(ref_types)::VARCHAR AS type, coalesce(unnest(ref_roles), '') AS role,
  unnest(generate_series(1, len(refs))) AS i
FROM osm_rels`);
  await run(`
CREATE OR REPLACE TABLE rels AS
SELECT r.oid, r.tags['type'] AS type, r.tags['name'] AS name, r.tags['name:en'] AS name_en,
  TRY_CAST(r.tags['admin_level'] AS INTEGER) AS lvl, r.tags['boundary'] AS boundary, r.tags['place'] AS place,
  ${population("r.tags['population']")} AS population, regexp_extract(r.tags['wikidata'], '^Q\\d+') AS wikidata,
  n.label, n.centre, to_json(r.tags)::VARCHAR AS tags
FROM osm_rels r LEFT JOIN (
  SELECT oid,
    first(ref ORDER BY i) FILTER (WHERE type = 'node' AND role = 'label') AS label,
    first(ref ORDER BY i) FILTER (WHERE type = 'node' AND role = 'admin_centre') AS centre
  FROM osm_members GROUP BY 1) n USING (oid)`);
  await run(`
CREATE OR REPLACE TABLE members AS
SELECT oid, ref AS wid, CASE WHEN role = 'inner' THEN 'inner' ELSE 'outer' END AS role
FROM osm_members WHERE type = 'way' AND role IN ('outer', 'inner', '')`);
  await run(`DROP TABLE osm_rels; DROP TABLE osm_members`);
}

// Distance in metres between two [lon, lat] points (good enough to rank gaps).
function metres([x1, y1], [x2, y2]) {
  const k = Math.cos(((y1 + y2) / 2) * (Math.PI / 180));
  return Math.hypot((x2 - x1) * k, y2 - y1) * 111320;
}

/**
 * The segments that close a boundary's gaps: given the dangling ends of its
 * lines (points that only one line reaches), joins the nearest pairs first,
 * each end at most once, ignoring gaps longer than maxMetres. Returns
 * [[a, b], …] as [lon, lat] pairs.
 *
 * A boundary that someone is halfway through editing (China's in November 2026,
 * along the disputed Arunachal Pradesh border) has a few such gaps, metres to
 * tens of kilometres long; closing them gives a shape that is wrong only around
 * the gaps, which is fine for finding a place's region and country.
 */
export function closeGaps(ends, maxMetres = 100000) {
  const pairs = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const d = metres(ends[i], ends[j]);
      if (d <= maxMetres) pairs.push([d, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set();
  const out = [];
  for (const [, i, j] of pairs) {
    if (used.has(i) || used.has(j)) continue;
    used.add(i);
    used.add(j);
    out.push([ends[i], ends[j]]);
  }
  return out;
}
