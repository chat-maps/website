// Builds the place index from OpenStreetMap alone (plus Wikidata QRank for
// ranking). It replaced a build from Overture Maps divisions. Issue #1.
//
//   node tools/build-places-osm.mjs [--pbf FILE] [--out DIR] [--boundaries-out DIR] [--cache DIR] [--osmium PATH] [--no-upload]
//
// Writes the index file (places-<hash>.bin) into --out (default out/places/),
// uploads it to the chat-maps R2 bucket and points data/places.json at it;
// see tools/place-index.mjs. --no-upload stops after writing the file.
// Also writes the boundary file (boundaries.fgb, boundaries.idx and the pointer boundaries.json) into
// --boundaries-out (default out/boundaries/); see tools/boundaries.mjs.
//
// Input: the filtered planet extract on R2 (pbfs/chatmaps-areas.osm.pbf, about
// 2.7 GB: boundaries, places, parks and the like with the ways and nodes they
// are drawn from), downloaded unless --pbf names a local copy. Uses the static
// osmium build from https://github.com/cldellow/osmium-tool (several times
// faster than stock osmium here), downloaded to the cache folder unless
// --osmium names another; Linux x86-64 or arm64. Needs about 55 GB of scratch disk
// in the cache folder.
//
// What becomes a place:
// - Administrative boundary relations with a name: levels 2-8 (countries to
//   municipalities) unless they are neighbourhoods, and levels 9-10 when they
//   are settlements (city, town, village, hamlet, municipality; localities at
//   level 9). The kind of place comes from the boundary's own place tag, else
//   its place node: its label member, the node with its Wikidata item, or for
//   municipal levels a same-named admin_centre or node inside.
// - Settlements drawn as multipolygons rather than boundaries.
// - Cities and towns that OSM maps only as a point, unless a place above
//   stands for them.
// - Destinations: ski areas, universities, parks and protected areas with a
//   name, 20 ha or more or well known (ski areas whatever their size), each
//   also under its alt_name, short_name and official_name.
// - Parts of places: districts, neighbourhoods, suburbs and the like drawn as
//   areas (see tools/place-parts.mjs), found by the boundary file's step.
// Relations whose rings don't close or cross (China's, mid-edit) are drawn
// from their ways, closing the gaps; see closeGaps in osm-relations.mjs.
//
// For each: its kind (country, region, county, municipality, city, town, …),
// its region and country by containment (the "Ontario, Canada" shown in
// search), its bounding box, population and QRank. Line format: see
// js/core/places.js. ODbL, © OpenStreetMap contributors; QRank is
// CC0.

import { DuckDBInstance } from "@duckdb/node-api";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { closeGaps, parseOplRelation } from "./osm-relations.mjs";
import { rowLine, buildIndex, writeIndex } from "./place-index.mjs";
import { writeBoundaries } from "./boundaries.mjs";
import { insertParts } from "./place-parts.mjs";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const PBF_URL = "https://chat-maps-r2.cldellow.com/pbfs/chatmaps-areas.osm.pbf";
// QRank as a SQLite database (table qrank: id, the item number without its Q,
// and qrank), republished weekly from qrank.wmcloud.org by
// github.com/hikeratlas/qrank: the same data, downloaded in seconds rather
// than minutes.
const QRANK_URL = "https://github.com/hikeratlas/qrank/releases/download/latest/qrank.db";
const cacheDir = arg("--cache", join(tmpdir(), "chat-map-places-osm"));
const outDir = arg("--out", new URL("../out/places/", import.meta.url).pathname);
const boundariesDir = arg("--boundaries-out", new URL("../out/boundaries/", import.meta.url).pathname);
// x86-64 or arm64, whichever this machine is.
const OSMIUM_URL = `https://github.com/cldellow/osmium-tool/releases/latest/download/osmium${process.arch === "arm64" ? "-arm64" : ""}`;
mkdirSync(cacheDir, { recursive: true });

// Progress lines, with the time since the build started.
const started = Date.now();
const step = (msg) => {
  const t = Math.round((Date.now() - started) / 1000);
  console.log(`[${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}] ${msg}`);
};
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

// An osmium command run alongside the rest of the build, writing `out`: to
// out.part, renamed when it succeeds, so a build stopped midway doesn't leave
// a partial file that looks made. Stopped if the build ends first.
const running = new Set();
process.on("exit", () => running.forEach((c) => c.kill()));
const runAsync = (cmdArgs, out) => new Promise((ok, fail) => {
  const c = spawn(osmium, [...cmdArgs, "-o", `${out}.part`], { stdio: "inherit" });
  running.add(c);
  c.on("error", fail).on("exit", (code) => {
    running.delete(c);
    if (code !== 0) return fail(new Error(`osmium ${cmdArgs[0]} exited ${code}`));
    renameSync(`${out}.part`, out);
    ok();
  });
});

// A step that makes `file` from `from`, skipped when file is newer.
async function make(file, from, run) {
  if (existsSync(file) && statSync(file).mtimeMs > statSync(from).mtimeMs) return file;
  await run();
  return file;
}

const pbf = arg("--pbf") || download(PBF_URL, join(cacheDir, "chatmaps-areas.osm.pbf"));
const qrankFile = download(QRANK_URL, join(cacheDir, "qrank.db"));
const timestamp = execFileSync(osmium, ["fileinfo", "-g", "header.option.timestamp", pbf], { encoding: "utf8" }).trim();
console.log(`OSM data as of ${timestamp}`);

// Destinations (parks, universities, ski areas) come from a second pass over
// the extract: started now, it runs alongside the places' (each osmium
// pass keeps about half of the cores busy).
const destinations = (async () => {
  const destPbf = await make(join(cacheDir, "dest.osm.pbf"), pbf, () =>
    runAsync(["tags-filter", "-O", "-f", "pbf", pbf, "wr/landuse=winter_sports", "wr/amenity=university", "wr/leisure=park,nature_reserve",
      "wr/boundary=national_park,protected_area"], join(cacheDir, "dest.osm.pbf")));
  return make(join(cacheDir, "dest.geojsonseq"), destPbf, () => {
    const config = join(cacheDir, "dest-export.json");
    // Every tag: the boundary file keeps them.
    writeFileSync(config, JSON.stringify({ attributes: { type: true, id: true } }));
    return runAsync(["export", "-O", "-c", config, "--geometry-types=polygon", "-f", "geojsonseq",
      "-x", "print_record_separator=false", destPbf], join(cacheDir, "dest.geojsonseq"));
  });
})();
// (A failure surfaces where it is awaited, not as an unhandled rejection.)
destinations.catch(() => {});

// Boundaries and places only, then their shapes: points for nodes, polygons
// for closed ways and boundary relations (outer and inner members only).
const adminPbf = await make(join(cacheDir, "admin.osm.pbf"), pbf, () => {
  step("filtering boundaries and places…");
  execFileSync(osmium, ["tags-filter", "-O", pbf, "nwr/boundary=administrative", "nwr/place", "-o", join(cacheDir, "admin.osm.pbf")], { stdio: "inherit" });
});
const shapes = await make(join(cacheDir, "admin.geojsonseq"), adminPbf, () => {
  step("building shapes…");
  const config = join(cacheDir, "export.json");
  writeFileSync(config, JSON.stringify({
    attributes: { type: true, id: true },
    include_tags: ["name", "name:en", "admin_level", "boundary", "place", "population", "wikidata"],
  }));
  execFileSync(osmium, ["export", "-O", "-c", config, "--geometry-types=point,polygon", "-f", "geojsonseq",
    "-x", "print_record_separator=false", adminPbf, "-o", join(cacheDir, "admin.geojsonseq")], { stdio: "inherit" });
});

const clean = (v) => (v == null ? "" : String(v).replace(/[\t\n\r\\]/g, " "));

// Every boundary and place relation with a name, read from its OPL: tags,
// label and admin_centre nodes, and the ways it is drawn with. The export
// above leaves out relations whose rings don't close or cross themselves
// (China's boundary was one, halfway through an edit); they are drawn from
// these ways further on.
await make(join(cacheDir, "rels.tsv"), adminPbf, async () => {
  step("reading relations…");
  const opl = join(cacheDir, "rels.opl");
  execFileSync(osmium, ["cat", "-O", "-t", "relation", "-f", "opl", adminPbf, "-o", opl], { stdio: "inherit" });
  await readRelations(opl);
});
async function readRelations(opl) {
  const rels = createWriteStream(join(cacheDir, "rels.tsv.part"));
  const members = createWriteStream(join(cacheDir, "members.tsv"));
  for await (const line of createInterface({ input: createReadStream(opl) })) {
    const r = parseOplRelation(line);
    const t = r?.tags;
    if (!t?.name || !(t.boundary === "administrative" || t.place)) continue;
    if (t.type !== "boundary" && t.type !== "multipolygon") continue;
    const node = (role) => r.members.find((m) => m.type === "n" && m.role === role)?.ref ?? "";
    // (Every tag too, as JSON, for the boundary file: no tab or line break in it.)
    rels.write([r.id, t.type, t.name, t["name:en"], t.admin_level, t.boundary, t.place, t.population, t.wikidata,
      node("label"), node("admin_centre")].map(clean).concat(JSON.stringify(t)).join("\t") + "\n");
    for (const m of r.members) {
      if (m.type === "w" && (m.role === "outer" || m.role === "inner" || m.role === "")) {
        members.write(`${r.id}\t${m.ref}\t${m.role === "inner" ? "inner" : "outer"}\n`);
      }
    }
  }
  await Promise.all([rels, members].map((w) => new Promise((ok) => w.end(ok))));
  execFileSync("mv", [join(cacheDir, "rels.tsv.part"), join(cacheDir, "rels.tsv")]);
}

// The destinations' osmium pass, finished before DuckDB starts: DuckDB takes
// most of the memory (an osmium export alongside it got the build killed).
const destShapes = await destinations;
const db = await (await DuckDBInstance.create(join(cacheDir, "build.duckdb"))).connect();
const run = (sql) => db.run(sql);
const all = async (sql) => (await db.runAndReadAll(sql)).getRowObjectsJson();
await run("INSTALL spatial; LOAD spatial; INSTALL sqlite; LOAD sqlite; SET geometry_always_xy = true; SET preserve_insertion_order = false;");

// The biggest feature osmium writes, in bytes of GeoJSON: about 24 MB in the
// December 2026 extract. DuckDB's JSON reader sizes its buffers by it (at
// 1 GB, reading the shapes ran out of memory).
const MAX_OBJECT = 128 << 20;

const SETTLEMENTS = "['city', 'town', 'village', 'hamlet']";
// Words after a settlement's name that make it its boundary's name: Estonian
// village, small borough, borough, town.
const SETTLEMENT_WORDS = ["küla", "alevik", "alev", "linn"];
// The population tag: "12,345", "12 345", "about 500" give the leading number.
const POPULATION = (x) => `TRY_CAST(regexp_replace(regexp_extract(${x}, '^[\\d ,.]*\\d'), '[ ,.]', '', 'g') AS BIGINT)`;


// Reading the shapes takes a few minutes; f.done marks a database that has them.
await make(join(cacheDir, "f.done"), shapes, async () => {
  step("reading shapes…");
  await run(`
CREATE OR REPLACE TABLE f AS
SELECT
  properties->>'@type' AS t,
  CAST(properties->>'@id' AS BIGINT) AS oid,
  properties->>'name' AS name,
  properties->>'name:en' AS name_en,
  properties->>'place' AS place,
  ${POPULATION("properties->>'population'")} AS population,
  regexp_extract(properties->>'wikidata', '^Q\\d+') AS wikidata,
  ST_GeomFromGeoJSON(geometry) AS g
FROM read_json('${shapes}', format = 'newline_delimited', maximum_object_size = ${MAX_OBJECT}, columns = {properties: 'JSON', geometry: 'JSON'})
WHERE properties->>'name' IS NOT NULL
  AND (properties->>'@type' = 'relation' OR (properties->>'@type' = 'node' AND properties->>'place' IS NOT NULL))`);
  writeFileSync(join(cacheDir, "f.done"), "");
});

step("loading relations…");
const V = (names) => `{${names.map((n) => `${n}: 'VARCHAR'`).join(", ")}}`;
await run(`
CREATE OR REPLACE TABLE rels AS
SELECT CAST(oid AS BIGINT) AS oid, type, name, name_en, TRY_CAST(lvl AS INTEGER) AS lvl, boundary, place,
  ${POPULATION("population")} AS population, regexp_extract(wikidata, '^Q\\d+') AS wikidata,
  TRY_CAST(label AS BIGINT) AS label, TRY_CAST(centre AS BIGINT) AS centre, tags
FROM read_csv('${join(cacheDir, "rels.tsv")}', delim = '\\t', header = false, quote = '', escape = '',
  columns = ${V(["oid", "type", "name", "name_en", "lvl", "boundary", "place", "population", "wikidata", "label", "centre", "tags"])})`);
await run(`
CREATE OR REPLACE TABLE members AS
SELECT * FROM read_csv('${join(cacheDir, "members.tsv")}', delim = '\\t', header = false,
  columns = {oid: 'BIGINT', wid: 'BIGINT', role: 'VARCHAR'})`);
await run(`CREATE OR REPLACE TABLE shape AS SELECT oid, first(g ORDER BY ST_Area(g) DESC) AS g FROM f WHERE t = 'relation' GROUP BY 1`);

// Relations the export couldn't draw: their rings don't close, or cross. Draw
// them from their ways instead: join the lines, close the gaps between
// dangling ends (nearest first), and keep every area the lines then enclose.
const missing = await all(`SELECT count(*) AS n FROM rels WHERE oid NOT IN (SELECT oid FROM shape)`);
step(`${missing[0].n} relations to draw from their ways…`);
const linesFile = join(cacheDir, "fallback-lines.geojsonseq");
await make(linesFile, shapes, async () => {
  const ids = join(cacheDir, "fallback-ways.txt");
  await run(`COPY (SELECT DISTINCT 'w' || wid FROM members WHERE oid NOT IN (SELECT oid FROM shape))
    TO '${ids}' (HEADER false, QUOTE '')`);
  const wpbf = join(cacheDir, "fallback-ways.osm.pbf");
  execFileSync(osmium, ["getid", "-O", "-r", "-i", ids, adminPbf, "-o", wpbf], { stdio: "inherit" });
  const config = join(cacheDir, "lines.json");
  // Every way as a line, closed or not.
  writeFileSync(config, JSON.stringify({ attributes: { id: true }, include_tags: [], linear_tags: true, area_tags: false }));
  execFileSync(osmium, ["export", "-O", "-n", "-c", config, "--geometry-types=linestring", "-f", "geojsonseq",
    "-x", "print_record_separator=false", wpbf, "-o", linesFile], { stdio: "inherit" });
});
await run(`
CREATE OR REPLACE TABLE lines AS
SELECT CAST(properties->>'@id' AS BIGINT) AS wid, ST_GeomFromGeoJSON(geometry) AS g
FROM read_json('${linesFile}', format = 'newline_delimited', maximum_object_size = ${MAX_OBJECT}, columns = {properties: 'JSON', geometry: 'JSON'})`);
await run(`
CREATE OR REPLACE TABLE merged AS
SELECT oid, role, unnest(ST_Dump(ST_LineMerge(ST_Union_Agg(l.g)))).geom AS g
FROM members m JOIN lines l USING (wid)
WHERE m.oid NOT IN (SELECT oid FROM shape)
GROUP BY oid, role`);
const ends = await all(`
SELECT oid, role, ST_X(p) AS x, ST_Y(p) AS y FROM (
  SELECT oid, role, ST_StartPoint(g) AS p FROM merged WHERE NOT ST_IsClosed(g)
  UNION ALL SELECT oid, role, ST_EndPoint(g) FROM merged WHERE NOT ST_IsClosed(g))
GROUP BY oid, role, p HAVING count(*) = 1`);
const byRing = Map.groupBy(ends, (e) => `${e.oid}\t${e.role}`);
const joins = [];
for (const [key, es] of byRing) {
  const [oid, role] = key.split("\t");
  for (const [a, b] of closeGaps(es.map((e) => [e.x, e.y]))) joins.push(`(${oid}, '${role}', 'LINESTRING(${a.join(" ")}, ${b.join(" ")})')`);
}
await run(`CREATE OR REPLACE TABLE joins (oid BIGINT, role VARCHAR, wkt VARCHAR)`);
for (let i = 0; i < joins.length; i += 1000) await run(`INSERT INTO joins VALUES ${joins.slice(i, i + 1000).join(", ")}`);
await run(`
CREATE OR REPLACE TABLE faces AS
WITH parts AS (
  SELECT oid, role, g FROM merged UNION ALL SELECT oid, role, ST_GeomFromText(wkt) FROM joins
),
polys AS (
  SELECT oid, role, unnest(ST_Dump(ST_Polygonize([ST_Union_Agg(g)]))).geom AS g FROM parts GROUP BY oid, role
)
SELECT oid, role, ST_Union_Agg(ST_MakeValid(g)) AS g FROM polys GROUP BY oid, role`);
await run(`
INSERT INTO shape
SELECT o.oid, CASE WHEN i.g IS NULL THEN o.g ELSE ST_Difference(o.g, i.g) END
FROM faces o LEFT JOIN faces i ON i.oid = o.oid AND i.role = 'inner'
WHERE o.role = 'outer' AND NOT ST_IsEmpty(o.g)`);
const drawn = await all(`SELECT count(*) AS n FROM faces WHERE role = 'outer'`);
step(`drew ${drawn[0].n}, closing ${joins.length} gaps`);

// Place nodes: what kind of place a boundary is, and its population when the
// boundary has none.
await run(`CREATE OR REPLACE TABLE pts AS SELECT oid, name, name_en, place, population, wikidata, g FROM f WHERE t = 'node'`);
await run(`
CREATE OR REPLACE TABLE by_wd AS
SELECT wikidata, first(oid ORDER BY list_contains(${SETTLEMENTS}, place) DESC, oid) AS node
FROM pts WHERE wikidata IS NOT NULL GROUP BY 1`);

// A boundary's place node: its label member, else the node with its Wikidata
// item (Kitchener's boundary has no place tag; its city node does). For
// municipal boundaries (level 7 and up, or none), also its admin_centre or a
// node inside when either has the same name; a district named after its main
// town is not that town.
step("matching boundaries to place nodes…");
await run(`
CREATE OR REPLACE TABLE rn AS
SELECT r.oid, coalesce(l.oid, w.node, CASE WHEN coalesce(r.lvl, 99) >= 7 THEN c.oid END) AS node,
  l.oid IS NULL AND w.node IS NOT NULL AS same_item, false AS by_word
FROM rels r
LEFT JOIN pts l ON l.oid = r.label
LEFT JOIN by_wd w ON w.wikidata = r.wikidata
LEFT JOIN pts c ON c.oid = r.centre AND c.name = r.name`);
await run(`
UPDATE rn SET node = m.node FROM (
  SELECT r.oid, min(p.oid) AS node
  FROM rn JOIN rels r USING (oid) JOIN shape s USING (oid) JOIN pts p ON p.name = r.name AND ST_Contains(s.g, p.g)
  WHERE rn.node IS NULL AND coalesce(r.lvl, 99) >= 7 GROUP BY 1) m
WHERE rn.oid = m.oid`);
// Estonia names a village's boundary "Ariste küla" (Ariste village) and its
// node "Ariste": a settlement node inside, named as the boundary without the
// word, is the place, and gives it its name.
await run(`
UPDATE rn SET node = m.node, by_word = true FROM (
  SELECT r.oid, min(p.oid) AS node
  FROM rn JOIN rels r USING (oid) JOIN shape s USING (oid)
  JOIN pts p ON p.name = regexp_extract(r.name, '^(.+) (${SETTLEMENT_WORDS.join("|")})$', 1) AND ST_Contains(s.g, p.g)
  WHERE rn.node IS NULL AND coalesce(r.lvl, 99) >= 7 AND list_contains(${SETTLEMENTS}, p.place) GROUP BY 1) m
WHERE rn.oid = m.oid`);

// Which boundaries are places. Levels 2-8 (countries to municipalities), except
// neighbourhoods at level 8 (Turkey's mahalle; Manhattan, level 7, has a
// suburb node but stays); levels 9-10 only when they are settlements, since
// most are wards, census areas and neighbourhoods. Level-10 localities are left
// out too: they are land parcels (48,000 Irish townlands). Then settlements
// drawn as multipolygons or boundaries without a level (Ukrainian villages,
// Belgrade), unless a boundary with a level already stands for them.
const NEIGHBOURHOODS = "['neighbourhood', 'quarter', 'suburb', 'city_block', 'plot', 'ward', 'subward']";
const KIND = `
  CASE
    WHEN r.boundary = 'administrative' AND r.lvl = 2 THEN 'country'
    WHEN x.place IN ('city', 'town', 'village', 'hamlet') THEN x.place
    -- place=region is vague (the Region of Waterloo's label node has it): a
    -- region only at level 4 and above.
    WHEN x.place IN ('state', 'province') OR (x.place = 'region' AND coalesce(r.lvl, 99) <= 4) THEN 'region'
    WHEN x.place = 'county' THEN 'county'
    WHEN x.place = 'municipality' THEN 'localadmin'
    WHEN r.lvl <= 4 THEN 'region'
    WHEN r.lvl <= 6 THEN 'county'
    ELSE 'locality'
  END`;
step("choosing places…");
await run(`
CREATE OR REPLACE TABLE b AS
WITH x AS (
  -- A settlement type wins: a municipality boundary drawn around one village
  -- (place=municipality, its label node place=village) is that village.
  SELECT r.oid,
    CASE WHEN list_contains(${SETTLEMENTS}, r.place) THEN r.place
         WHEN list_contains(${SETTLEMENTS}, p.place) THEN p.place
         ELSE coalesce(r.place, p.place) END AS place,
    p.oid AS node, rn.same_item OR rn.by_word AS same_item,
    p.name AS node_name, p.name_en AS node_name_en, p.population AS node_population, p.wikidata AS node_wikidata
  FROM rels r JOIN rn USING (oid) LEFT JOIN pts p ON p.oid = rn.node
)
SELECT r.oid, r.lvl, r.boundary, r.wikidata, x.node, x.node_wikidata,
  -- Greater London has London's Wikidata item: call it London. Likewise
  -- Ariste küla is Ariste.
  CASE WHEN x.same_item AND x.place IN ('city', 'town', 'village', 'hamlet') THEN x.node_name ELSE r.name END AS name,
  CASE WHEN x.same_item AND x.place IN ('city', 'town', 'village', 'hamlet') THEN x.node_name_en ELSE r.name_en END AS name_en,
  coalesce(r.name_en, r.name) AS own_name,
  ${KIND} AS kind,
  coalesce(r.population, x.node_population) AS population,
  s.g
FROM rels r JOIN x USING (oid) JOIN shape s USING (oid)
WHERE (r.boundary = 'administrative' AND r.lvl BETWEEN 2 AND 7)
   OR (r.boundary = 'administrative' AND r.lvl = 8 AND NOT list_contains(${NEIGHBOURHOODS}, coalesce(x.place, '')))
   OR (r.boundary = 'administrative' AND r.lvl IN (9, 10)
       AND (list_contains(['city', 'town', 'village', 'hamlet', 'municipality'], x.place) OR (x.place = 'locality' AND r.lvl = 9)))
   OR ((r.boundary IS DISTINCT FROM 'administrative' OR r.lvl IS NULL) AND list_contains(${SETTLEMENTS}, r.place))`);
await run(`
DELETE FROM b WHERE lvl IS NULL AND (
  (wikidata IS NOT NULL AND wikidata IN (SELECT wikidata FROM b WHERE lvl IS NOT NULL AND wikidata IS NOT NULL))
  OR (node IS NOT NULL AND node IN (SELECT node FROM b WHERE lvl IS NOT NULL AND node IS NOT NULL)))`);

// Boundaries that are the same place: Paris's commune, département and
// arrondissement, or a French canton and its main commune, are all labelled
// with one place node. Keep one per node and kind: the one with the node's
// Wikidata item, else the most specific level.
await run(`
DELETE FROM b WHERE oid IN (
  SELECT oid FROM (
    SELECT oid, row_number() OVER (PARTITION BY node, kind
      ORDER BY (wikidata IS NOT DISTINCT FROM node_wikidata) DESC, lvl DESC NULLS LAST, oid) AS rk
    FROM b WHERE node IS NOT NULL)
  WHERE rk > 1)`);

// Each place's region and country, by a point inside it. The region is the
// containing level 3-4 boundary of kind region, preferring level 4 (France's
// level 3 is "France métropolitaine"); provinces below that, like Barcelona's,
// are too small to name.
step("finding regions and countries…");
// Big boundaries are cut into pieces of at most 4096 points first: every place
// in China is inside China's bounding box, so without pieces each one is tested
// against all 156,000 points of its outline (7 minutes; 1 with pieces).
await run(`
CREATE OR REPLACE TABLE containers AS
SELECT oid, name, name_en, lvl,
  CASE WHEN ST_NPoints(g) > 4096 THEN unnest(ST_Dump(ST_Subdivide(g, 4096))).geom ELSE g END AS g
FROM b WHERE boundary = 'administrative' AND (lvl = 2 OR (kind = 'region' AND lvl BETWEEN 3 AND 4))`);
await run(`
CREATE OR REPLACE TABLE parents AS
SELECT i.oid,
  first(coalesce(c.name_en, c.name) ORDER BY c.lvl DESC, c.oid) FILTER (WHERE c.lvl > 2 AND c.oid <> i.oid) AS region,
  -- Disputed areas (Crimea) are inside two countries: take the same one each time.
  first(coalesce(c.name_en, c.name) ORDER BY c.oid) FILTER (WHERE c.lvl = 2 AND c.oid <> i.oid) AS country
FROM (SELECT oid, ST_PointOnSurface(g) AS pt FROM b) i JOIN containers c ON ST_Intersects(c.g, i.pt)
GROUP BY 1`);

// Cities and towns that OSM maps only as a point, unless a place above stands
// for them. Their box is a rough guess from population: about 4 km across for
// a town, 50 km for a big city.
step("adding point-only cities and towns…");
await run(`
CREATE OR REPLACE TABLE p_only AS
SELECT p.* FROM pts p
WHERE p.place IN ('city', 'town')
  AND p.oid NOT IN (SELECT node FROM b WHERE node IS NOT NULL)
  AND (p.wikidata IS NULL OR p.wikidata NOT IN (SELECT wikidata FROM b WHERE wikidata IS NOT NULL))`);
await run(`
CREATE OR REPLACE TABLE p_parents AS
SELECT p.oid,
  first(coalesce(c.name_en, c.name) ORDER BY c.lvl DESC, c.oid) FILTER (WHERE c.lvl > 2) AS region,
  first(coalesce(c.name_en, c.name) ORDER BY c.oid) FILTER (WHERE c.lvl = 2) AS country
FROM p_only p JOIN containers c ON ST_Intersects(c.g, p.g)
GROUP BY 1`);

// Destinations that can be the map's area as a place can: ski areas,
// universities, parks and protected areas ("ski runs at Whistler Blackcomb",
// "add ubc"; issues #31, #32, #9). A national park is a park.
step("reading destinations…");
await run(`
CREATE OR REPLACE TABLE d AS
SELECT *, ST_Area(g) * 111320 * 111320 * cos(radians(ST_Y(ST_Centroid(g)))) / 10000 AS ha FROM (
  SELECT substr(properties->>'@type', 1, 1) || (properties->>'@id') AS osm,
    properties->>'name' AS name, properties->>'name:en' AS name_en,
    -- Also found as: "UBC Vancouver" (alt_name), "Algonquin Park" (short_name),
    -- and without a leading "The".
    list_distinct(list_filter(list_transform(
      list_concat(string_split(coalesce(properties->>'alt_name', ''), ';'),
        [properties->>'short_name', properties->>'official_name', regexp_extract(properties->>'name', '^The (.+)$', 1)]),
      lambda x: trim(x)), lambda x: x IS NOT NULL AND x <> '' AND x <> properties->>'name' AND x IS DISTINCT FROM properties->>'name:en')) AS aliases,
    regexp_extract(properties->>'wikidata', '^Q\\d+') AS wikidata,
    CASE WHEN properties->>'landuse' = 'winter_sports' THEN 'ski_area'
         WHEN properties->>'amenity' = 'university' THEN 'university'
         WHEN properties->>'boundary' = 'national_park' OR properties->>'leisure' = 'park' THEN 'park'
         WHEN properties->>'boundary' = 'protected_area' OR properties->>'leisure' = 'nature_reserve' THEN 'protected_area' END AS kind,
    -- Every tag, for the boundary file.
    json_merge_patch(properties, '{"@type": null, "@id": null}')::VARCHAR AS tags,
    ST_GeomFromGeoJSON(geometry) AS g
  FROM read_json('${destShapes}', format = 'newline_delimited', maximum_object_size = ${MAX_OBJECT}, columns = {properties: 'JSON', geometry: 'JSON'})
  WHERE properties->>'name' IS NOT NULL)
WHERE kind IS NOT NULL`);

step("joining QRank…");
// Only the items used here: joining all of QRank (millions of rows) twice
// against the shapes runs out of memory.
await run(`
CREATE OR REPLACE TABLE q AS
SELECT 'Q' || id AS wikidata, qrank FROM sqlite_scan('${qrankFile}', 'qrank')
WHERE 'Q' || id IN (SELECT wikidata FROM b UNION SELECT node_wikidata FROM b UNION SELECT wikidata FROM p_only UNION SELECT wikidata FROM d
  -- (Every relation's: the parts of places, tools/boundaries.mjs bsub, are ranked too.)
  UNION SELECT wikidata FROM rels)`);

// Which destinations: named, and 20 ha or more or well known (QRank 10,000 and
// up keeps Russell Square; a Wikidata item alone doesn't: dozens of tiny
// "Central Park"s have one). Ski areas whatever their size. Not ones that are
// an admin place too.
step("choosing destinations…");
await run(`
CREATE OR REPLACE TABLE dk AS
SELECT d.*, q.qrank FROM d LEFT JOIN q USING (wikidata)
WHERE (d.kind = 'ski_area' OR d.ha >= 20 OR q.qrank >= 10000)
  AND (d.wikidata IS NULL OR d.wikidata NOT IN (SELECT wikidata FROM b WHERE wikidata IS NOT NULL))`);
// One place mapped twice (a national park as both boundary=national_park and
// boundary=protected_area, or a park's way inside its protected area): keep
// the biggest, per Wikidata item and per name where their boxes overlap.
await run(`
DELETE FROM dk WHERE osm IN (
  SELECT osm FROM (SELECT osm, row_number() OVER (PARTITION BY wikidata ORDER BY ha DESC, osm) AS rk FROM dk WHERE wikidata IS NOT NULL)
  WHERE rk > 1)`);
await run(`
DELETE FROM dk WHERE osm IN (
  SELECT y.osm FROM dk x JOIN dk y ON lower(x.name) = lower(y.name) AND x.osm <> y.osm
    AND ST_Intersects(ST_Envelope(x.g), ST_Envelope(y.g)) AND (x.ha > y.ha OR (x.ha = y.ha AND x.osm < y.osm)))`);
// A destination's context starts with the town it's in: the smallest
// settlement or municipality around a point inside it.
await run(`
CREATE OR REPLACE TABLE towns AS
SELECT oid, coalesce(name_en, name) AS name, ST_Area(g) AS area, g FROM b
WHERE kind IN ('megacity', 'city', 'town', 'village', 'hamlet', 'localadmin', 'locality')`);
await run(`
CREATE OR REPLACE TABLE d_parents AS
WITH pt AS (SELECT osm, ST_PointOnSurface(g) AS pt FROM dk),
t AS (SELECT pt.osm, first(t.name ORDER BY t.area, t.oid) AS town FROM pt JOIN towns t ON ST_Intersects(t.g, pt.pt) GROUP BY 1),
c AS (
  SELECT pt.osm,
    first(coalesce(c.name_en, c.name) ORDER BY c.lvl DESC, c.oid) FILTER (WHERE c.lvl > 2) AS region,
    first(coalesce(c.name_en, c.name) ORDER BY c.oid) FILTER (WHERE c.lvl = 2) AS country
  FROM pt JOIN containers c ON ST_Intersects(c.g, pt.pt) GROUP BY 1)
SELECT pt.osm, t.town, c.region, c.country FROM pt LEFT JOIN t USING (osm) LEFT JOIN c USING (osm)`);

await run(`
CREATE OR REPLACE TABLE out AS
SELECT 'r' || b.oid AS osm, b.name, b.name_en, b.kind, pr.region, pr.country, b.population,
  -- Birmingham's boundary is the council district (Q20986424); its city node
  -- has the city's item, which is the one people look at.
  greatest(q.qrank, qn.qrank) AS qrank,
  ST_XMin(b.g) AS w, ST_YMin(b.g) AS s, ST_XMax(b.g) AS e, ST_YMax(b.g) AS n, NULL::VARCHAR AS town
FROM b LEFT JOIN parents pr USING (oid) LEFT JOIN q USING (wikidata) LEFT JOIN q qn ON qn.wikidata = b.node_wikidata
UNION ALL
SELECT 'n' || p.oid, p.name, p.name_en, p.place, pp.region, pp.country, p.population, q.qrank,
  ST_X(p.g) - r / cos(radians(ST_Y(p.g))), ST_Y(p.g) - r, ST_X(p.g) + r / cos(radians(ST_Y(p.g))), ST_Y(p.g) + r, NULL
FROM (SELECT *, greatest(2, least(25, 0.008 * sqrt(coalesce(population, 0)))) / 111.0 AS r FROM p_only) p
LEFT JOIN p_parents pp USING (oid) LEFT JOIN q USING (wikidata)`);
// A boundary named after its town is still found by its own name ("Greater
// London", "Municipality of Jasper").
await run(`
INSERT INTO out
SELECT o.osm, b.own_name, NULL, o.kind, o.region, o.country, o.population, o.qrank, o.w, o.s, o.e, o.n, NULL
FROM out o JOIN b ON o.osm = 'r' || b.oid
WHERE b.own_name <> coalesce(b.name_en, b.name)`);
// Destinations, each also under its other names. Their size in hectares
// stands in for population, for ranking.
await run(`
INSERT INTO out
SELECT dk.osm, n.name, CASE WHEN n.main THEN dk.name_en END, dk.kind, dp.region, dp.country, round(dk.ha), dk.qrank,
  ST_XMin(dk.g), ST_YMin(dk.g), ST_XMax(dk.g), ST_YMax(dk.g), dp.town
FROM dk JOIN d_parents dp USING (osm),
  LATERAL (SELECT dk.name AS name, true AS main UNION ALL SELECT unnest(dk.aliases), false) n`);
// The places' polygons, for the app's outlines and anyone else (issue #67):
// written to --boundaries-out, not uploaded (see tools/boundaries.mjs).
mkdirSync(boundariesDir, { recursive: true });
await writeBoundaries({ run, all, step, outDir: boundariesDir });
// Parts of places, from the boundary file's tables: what they are and where.
await insertParts({ run });

const rows = await all(`SELECT * FROM out ORDER BY osm`);
step(`${rows.length} places`);

const lines = rows.map(rowLine);
const info = { source: "osm", timestamp };
writeIndex(buildIndex(lines, info), outDir, info, { upload: !args.includes("--no-upload") });
