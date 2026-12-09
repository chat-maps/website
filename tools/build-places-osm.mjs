// Builds the place index in data/places/ from OpenStreetMap alone (plus
// Wikidata QRank for ranking), replacing the Overture build
// (tools/build-places.mjs). Issue #1.
//
//   node tools/build-places-osm.mjs [--pbf FILE] [--out DIR] [--cache DIR] [--osmium PATH]
//
// Input: the filtered planet extract on R2 (pbfs/chatmaps-areas.osm.pbf, about
// 2.7 GB: boundaries, places, parks and the like with the ways and nodes they
// are drawn from), downloaded unless --pbf names a local copy. Uses the static
// osmium build from https://github.com/cldellow/osmium-tool (several times
// faster than stock osmium here), downloaded to the cache folder unless
// --osmium names another; Linux x86-64 only. Needs about 30 GB of scratch disk
// in the cache folder.
//
// What becomes a place:
// - Administrative boundary relations (admin_level 2-10) with a name. Levels
//   9-10 only when OSM says they are a city, town, village or hamlet, since
//   they are mostly neighbourhoods and wards.
// - Cities and towns that OSM maps only as a point (London, England: its
//   boundary is Greater London, another place), unless a boundary already
//   stands for them (same Wikidata item, or same name around the point).
//
// For each: its kind (country, region, county, municipality, city, town, …),
// its region and country by containment (the "Ontario, Canada" shown in
// search), its bounding box, population and QRank. Same output format as
// before, see js/core/places.js. ODbL, © OpenStreetMap contributors; QRank is
// CC0.

import { DuckDBInstance } from "@duckdb/node-api";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { placeLine, writeShards } from "./place-shards.mjs";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const PBF_URL = "https://chat-maps-r2.cldellow.com/pbfs/chatmaps-areas.osm.pbf";
const QRANK_URL = "https://qrank.toolforge.org/download/qrank.csv.gz";
const cacheDir = arg("--cache", join(tmpdir(), "chat-map-places-osm"));
const outDir = arg("--out", new URL("../data/places/", import.meta.url).pathname);
const OSMIUM_URL = "https://github.com/cldellow/osmium-tool/releases/latest/download/osmium";
mkdirSync(cacheDir, { recursive: true });

const fresh = (file, days) => existsSync(file) && Date.now() - statSync(file).mtimeMs < days * 864e5;

function download(url, file) {
  if (fresh(file, 7)) return file;
  console.log(`downloading ${url}`);
  execFileSync("curl", ["-fsSL", "-o", file, url], { stdio: "inherit" });
  return file;
}

// The binary must be named osmium: it picks its command from its own name.
const binDir = join(cacheDir, "bin");
mkdirSync(binDir, { recursive: true });
const osmium = arg("--osmium") || download(OSMIUM_URL, join(binDir, "osmium"));
if (!arg("--osmium")) chmodSync(osmium, 0o755);

// A step that makes `file` from `from`, skipped when file is newer.
function make(file, from, run) {
  if (existsSync(file) && statSync(file).mtimeMs > statSync(from).mtimeMs) return file;
  run();
  return file;
}

const pbf = arg("--pbf") || download(PBF_URL, join(cacheDir, "chatmaps-areas.osm.pbf"));
const qrankFile = download(QRANK_URL, join(cacheDir, "qrank.csv.gz"));
const timestamp = execFileSync(osmium, ["fileinfo", "-g", "header.option.timestamp", pbf], { encoding: "utf8" }).trim();
console.log(`OSM data as of ${timestamp}`);

// Boundaries and places only, then their shapes: points for nodes, polygons
// for closed ways and boundary relations (outer and inner members only).
const adminPbf = make(join(cacheDir, "admin.osm.pbf"), pbf, () => {
  console.log("filtering boundaries and places…");
  execFileSync(osmium, ["tags-filter", "-O", pbf, "nwr/boundary=administrative", "nwr/place", "-o", join(cacheDir, "admin.osm.pbf")], { stdio: "inherit" });
});
const shapes = make(join(cacheDir, "admin.geojsonseq"), adminPbf, () => {
  console.log("building shapes…");
  const config = join(cacheDir, "export.json");
  writeFileSync(config, JSON.stringify({
    attributes: { type: true, id: true },
    include_tags: ["name", "name:en", "admin_level", "boundary", "place", "population", "wikidata"],
  }));
  execFileSync(osmium, ["export", "-O", "-c", config, "--geometry-types=point,polygon", "-f", "geojsonseq",
    "-x", "print_record_separator=false", adminPbf, "-o", join(cacheDir, "admin.geojsonseq")], { stdio: "inherit" });
});

const db = await (await DuckDBInstance.create(join(cacheDir, "build.duckdb"))).connect();
const run = (sql) => db.run(sql);
await run("INSTALL spatial; LOAD spatial;");

console.log("reading shapes…");
await run(`
CREATE OR REPLACE TABLE f AS
SELECT
  properties->>'@type' AS t,
  CAST(properties->>'@id' AS BIGINT) AS oid,
  properties->>'name' AS name,
  properties->>'name:en' AS name_en,
  TRY_CAST(properties->>'admin_level' AS INTEGER) AS lvl,
  properties->>'boundary' AS boundary,
  properties->>'place' AS place,
  -- "12,345", "12 345", "about 500": the leading number
  TRY_CAST(regexp_replace(regexp_extract(properties->>'population', '^[\\d ,.]*\\d'), '[ ,.]', '', 'g') AS BIGINT) AS population,
  regexp_extract(properties->>'wikidata', '^Q\\d+') AS wikidata,
  ST_GeomFromGeoJSON(geometry) AS g
FROM read_json('${shapes}', format = 'newline_delimited', maximum_object_size = 1073741824, columns = {properties: 'JSON', geometry: 'JSON'})
WHERE properties->>'name' IS NOT NULL`);

// Place nodes: what kind of place a boundary is (Kitchener's boundary has no
// place tag; its city node, with the same Wikidata item, does), and the
// population when the boundary has none.
await run(`
CREATE OR REPLACE TABLE pts AS
SELECT oid, name, name_en, place, population, wikidata, g FROM f
WHERE t = 'node' AND place IS NOT NULL`);
await run(`
CREATE OR REPLACE TABLE by_wd AS
SELECT wikidata,
  arg_max(place, list_position(['city', 'town', 'village', 'hamlet', 'municipality', 'county', 'region', 'province', 'state'], place)
    IS NOT NULL) AS place,
  max(population) AS population
FROM pts WHERE wikidata IS NOT NULL GROUP BY 1`);

const KIND = `
  CASE
    WHEN a.lvl = 2 THEN 'country'
    WHEN coalesce(a.place, w.place) IN ('city', 'town', 'village', 'hamlet') THEN coalesce(a.place, w.place)
    WHEN coalesce(a.place, w.place) IN ('state', 'province', 'region') THEN 'region'
    WHEN coalesce(a.place, w.place) = 'county' THEN 'county'
    WHEN coalesce(a.place, w.place) = 'municipality' THEN 'localadmin'
    WHEN a.lvl <= 4 THEN 'region'
    WHEN a.lvl <= 6 THEN 'county'
    ELSE 'locality'
  END`;

console.log("choosing boundaries…");
await run(`
CREATE OR REPLACE TABLE b AS
SELECT a.t, a.oid, a.name, a.name_en, a.lvl, a.wikidata,
  ${KIND} AS kind,
  coalesce(a.population, w.population) AS population,
  a.g
FROM f a LEFT JOIN by_wd w USING (wikidata)
WHERE a.t IN ('relation', 'way') AND a.boundary = 'administrative' AND a.lvl BETWEEN 2 AND 10
  AND (a.lvl <= 8 OR coalesce(a.place, w.place) IN ('city', 'town', 'village', 'hamlet'))`);
await run(`DELETE FROM b WHERE t = 'way'`); // ways can't be named as places by the app ("r123" ids)

// Each place's region and country, by a point inside it. The region is the
// containing boundary of kind region with the highest level below 2 (level 4
// in most countries; France's level 3 is "France métropolitaine").
console.log("finding regions and countries…");
await run(`
CREATE OR REPLACE TABLE inside AS
SELECT oid, ST_PointOnSurface(g) AS pt FROM b`);
await run(`
CREATE OR REPLACE TABLE containers AS
SELECT oid, name, lvl, kind, g FROM b WHERE lvl = 2 OR kind = 'region'`);
await run(`
CREATE OR REPLACE TABLE parents AS
SELECT i.oid,
  arg_max(c.name, c.lvl) FILTER (WHERE c.lvl > 2 AND c.oid <> i.oid) AS region,
  any_value(c.name) FILTER (WHERE c.lvl = 2 AND c.oid <> i.oid) AS country
FROM inside i JOIN containers c ON ST_Contains(c.g, i.pt)
GROUP BY 1`);

// Point-only cities and towns. Their box is a rough guess from population:
// about 4 km across for a town, 50 km for London.
console.log("adding point-only cities and towns…");
await run(`
CREATE OR REPLACE TABLE p_only AS
SELECT p.* FROM pts p
WHERE p.place IN ('city', 'town')
  AND (p.wikidata IS NULL OR p.wikidata NOT IN (SELECT wikidata FROM b WHERE wikidata IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM b WHERE b.lvl >= 6 AND b.name = p.name AND ST_Contains(b.g, p.g))`);
await run(`
CREATE OR REPLACE TABLE p_parents AS
SELECT p.oid,
  arg_max(c.name, c.lvl) FILTER (WHERE c.lvl > 2) AS region,
  any_value(c.name) FILTER (WHERE c.lvl = 2) AS country
FROM p_only p JOIN containers c ON ST_Contains(c.g, p.g)
GROUP BY 1`);

console.log("joining QRank…");
await run(`CREATE OR REPLACE TABLE q AS SELECT Entity AS wikidata, QRank AS qrank FROM read_csv('${qrankFile}')`);

const reader = await db.runAndReadAll(`
SELECT 'r' || b.oid AS osm, b.name, b.name_en, b.kind, pr.region, pr.country, b.population, q.qrank,
  ST_XMin(b.g) AS w, ST_YMin(b.g) AS s, ST_XMax(b.g) AS e, ST_YMax(b.g) AS n
FROM b LEFT JOIN parents pr USING (oid) LEFT JOIN q USING (wikidata)
UNION ALL
SELECT 'n' || p.oid, p.name, p.name_en, p.place, pp.region, pp.country, p.population, q.qrank,
  ST_X(p.g) - r / cos(radians(ST_Y(p.g))), ST_Y(p.g) - r, ST_X(p.g) + r / cos(radians(ST_Y(p.g))), ST_Y(p.g) + r
FROM (SELECT *, greatest(2, least(25, 0.008 * sqrt(coalesce(population, 0)))) / 111.0 AS r FROM p_only) p
LEFT JOIN p_parents pp USING (oid) LEFT JOIN q USING (wikidata)
ORDER BY osm`);
const rows = reader.getRowObjectsJson();
console.log(`${rows.length} places`);

const lines = rows.map((r) =>
  placeLine({
    osm: r.osm,
    name: r.name_en || r.name,
    kind: r.kind,
    // Region and country, enough to tell same-named places apart.
    context: [r.kind === "region" || r.kind === "country" ? null : r.region, r.kind === "country" ? null : r.country].filter(Boolean).join(", "),
    bbox: [r.w, r.s, r.e, r.n],
    qrank: r.qrank,
    population: r.population,
  }),
);
writeShards(lines, outDir, { source: "osm", timestamp });
