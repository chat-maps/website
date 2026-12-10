// The parts of places in the place index (issue #4): districts,
// neighbourhoods, suburbs, quarters, boroughs and wards, so "bike lanes in
// Leslieville" finds Leslieville. For tools/build-places-osm.mjs, after the
// boundary file's tables (tools/boundaries.mjs: bsub, the parts, and
// bparents, every place's and part's parents, nearest first).
//
// A part's context is the town it's in, then that town's region and country:
// "Leslieville (neighbourhood) · Toronto, Ontario, Canada".

// Numbered units: Indonesia's tens of thousands of "RW 01" and "RT 03 Desa
// Sukamaju" (rukun warga, rukun tetangga), "Dusun II"; and names that are
// only a number.
export const JUNK = "^((rw|rt|rk|dusun|lingkungan)[ .]*[0-9ivx]+\\b.*|[0-9ivx]+[a-z]?)$";

const TOWNS = "['megacity', 'city', 'town', 'village', 'hamlet', 'localadmin', 'locality']";
// Of the towns around it, the nearest settlement; failing one, the nearest
// municipality or locality (Chicago's community areas are in historic
// townships, "localities", inside the city: Chicago is their town).
const TOWN_ORDER = "list_contains(['localadmin', 'locality'], o.kind), up.i";

/** Add the parts to the place rows (table out); again, replacing them. */
export async function insertParts({ run }) {
  await run(`DELETE FROM out WHERE osm IN (SELECT osm FROM bsub)`);
  await run(`
INSERT INTO out
WITH up AS (
  SELECT bp.osm, t.par, t.i FROM bparents bp, unnest(cast(bp.parents AS VARCHAR[])) WITH ORDINALITY t(par, i)
  WHERE bp.osm IN (SELECT osm FROM bsub)),
ctx AS (
  SELECT up.osm,
    first(coalesce(o.name_en, o.name) ORDER BY ${TOWN_ORDER}) FILTER (WHERE list_contains(${TOWNS}, o.kind)) AS town,
    first(o.region ORDER BY ${TOWN_ORDER}) FILTER (WHERE list_contains(${TOWNS}, o.kind)) AS town_region,
    first(o.region ORDER BY up.i) AS region,
    first(o.country ORDER BY up.i) AS country
  FROM up JOIN out o ON o.osm = up.par GROUP BY 1)
SELECT s.osm, s.name, s.name_en, s.kind, coalesce(c.town_region, c.region), c.country, s.population, s.qrank,
  ST_XMin(s.g), ST_YMin(s.g), ST_XMax(s.g), ST_YMax(s.g), c.town
FROM bsub s LEFT JOIN ctx c USING (osm)
WHERE NOT regexp_matches(lower(coalesce(s.name_en, s.name)), '${JUNK}')
  -- (A district named as its town, "Kitchener" in Kitchener, is the town to anyone searching.)
  AND lower(coalesce(s.name_en, s.name)) <> lower(coalesce(c.town, ''))`);
}
