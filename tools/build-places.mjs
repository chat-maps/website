// Builds the place index in data/places/ from Overture Maps divisions (only
// what came from OpenStreetMap) ranked by Wikidata QRank. Run on a dev
// machine every few months:
//
//   node tools/build-places.mjs [--release 2026-11-18.0] [--cache DIR]
//
// Downloads ~130 MB (QRank) and reads ~1 GB of Overture columns over HTTP.
// Output: one file per 2-letter name prefix plus index.json, see
// js/core/places.js for the format. ODbL, from © OpenStreetMap contributors via
// Overture Maps Foundation; QRank is CC0.

import { DuckDBInstance } from "@duckdb/node-api";
import { mkdirSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nameKey, KINDS } from "../js/core/places.js";
import { shortNameLines } from "./place-names.mjs";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const OVERTURE = "https://overturemaps-us-west-2.s3.amazonaws.com";
const cacheDir = arg("--cache", join(tmpdir(), "chat-map-places"));
const outDir = new URL("../data/places/", import.meta.url).pathname;

async function latestRelease() {
  const xml = await (await fetch(`${OVERTURE}/?list-type=2&prefix=release/&delimiter=/`)).text();
  return [...xml.matchAll(/<Prefix>release\/([^<]+)\/<\/Prefix>/g)].map((m) => m[1]).sort().at(-1);
}

async function parquetUrls(release, type) {
  const xml = await (await fetch(`${OVERTURE}/?list-type=2&prefix=release/${release}/theme=divisions/type=${type}/`)).text();
  return [...xml.matchAll(/<Key>([^<]+\.parquet)<\/Key>/g)].map((m) => `${OVERTURE}/${m[1]}`);
}

async function download(url, file) {
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 7 * 864e5) return file;
  console.log(`downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

const release = arg("--release") || (await latestRelease());
console.log(`Overture release ${release}`);
mkdirSync(cacheDir, { recursive: true });
const qrankFile = await download("https://qrank.toolforge.org/download/qrank.csv.gz", join(cacheDir, "qrank.csv.gz"));
const divisions = await parquetUrls(release, "division");
const areas = await parquetUrls(release, "division_area");
const list = (urls) => `[${urls.map((u) => `'${u}'`).join(", ")}]`;

// The environment may carry placeholder AWS credentials; these are public HTTPS reads.
delete process.env.AWS_ACCESS_KEY_ID;
delete process.env.AWS_SECRET_ACCESS_KEY;
const db = await (await DuckDBInstance.create(join(cacheDir, "build.duckdb"))).connect();
const run = (sql) => db.run(sql);
await run("INSTALL httpfs; LOAD httpfs;");

console.log("reading divisions…");
// A field counts only if Overture says it came from OpenStreetMap. Sources are
// listed per field: the record itself (property ""), and overrides such as
// "/properties/names/common/en" or "/properties/names/rules/3" (1-based).
await run(`
CREATE OR REPLACE TABLE d AS
WITH raw AS (
  SELECT id, subtype, class, wikidata, population, names, hierarchies, sources, bbox,
    [s.property FOR s IN sources IF s.dataset <> 'OpenStreetMap'] AS foreign_props,
    [s FOR s IN sources IF coalesce(s.property, '') = ''] AS base
  FROM read_parquet(${list(divisions)})
  WHERE subtype IN ('country', 'dependency', 'region', 'county', 'localadmin', 'locality')
)
SELECT
  id, subtype, class,
  CASE WHEN list_contains(foreign_props, '/properties/wikidata') THEN NULL ELSE wikidata END AS wikidata,
  CASE WHEN list_contains(foreign_props, '/properties/population') THEN NULL ELSE population END AS population,
  names.primary AS name,
  CASE WHEN list_contains(foreign_props, '/properties/names/common/en') THEN NULL ELSE names.common['en'] END AS name_en,
  [h.name FOR h IN hierarchies[1]] AS hierarchy,
  CAST(regexp_extract(list_filter([s.record_id FOR s IN base], lambda x: x LIKE 'r%')[1], '^r(\\d+)', 1) AS BIGINT) AS rel,
  CAST(regexp_extract(list_filter([s.record_id FOR s IN base], lambda x: x LIKE 'n%')[1], '^n(\\d+)', 1) AS BIGINT) AS node,
  bbox.xmin AS px, bbox.ymin AS py
FROM raw
WHERE len(base) > 0 AND list_bool_and([s.dataset = 'OpenStreetMap' FOR s IN base])
`);
// A boundary relation often has no population while the town's point does
// (Municipality of Jasper and Jasper's point share a Wikidata item): keep the
// point's, before the points are dropped below.
await run(`
CREATE OR REPLACE TABLE point_pop AS
SELECT wikidata, max(population) AS population FROM d
WHERE rel IS NULL AND node IS NOT NULL AND wikidata IS NOT NULL AND population > 0
GROUP BY 1`);
await run(`
UPDATE d SET population = point_pop.population FROM point_pop
WHERE d.wikidata = point_pop.wikidata AND d.rel IS NOT NULL AND coalesce(d.population, 0) = 0`);
// Places with an OSM boundary, plus cities and towns that OSM maps only as a
// point (London, England is one: its boundary is Greater London, a different
// Wikidata item).
await run(`DELETE FROM d WHERE name IS NULL OR (rel IS NULL AND NOT (
  subtype = 'locality' AND class IN ('megacity', 'city', 'town') AND node IS NOT NULL))`);

console.log("reading area bounding boxes…");
await run(`
CREATE OR REPLACE TABLE a AS
SELECT division_id AS id,
  min(bbox.xmin) AS w, min(bbox.ymin) AS s, max(bbox.xmax) AS e, max(bbox.ymax) AS n
FROM read_parquet(${list(areas)})
WHERE class = 'land' OR class IS NULL
GROUP BY 1`);

console.log("joining QRank…");
await run(`CREATE OR REPLACE TABLE q AS SELECT Entity AS wikidata, QRank AS qrank FROM read_csv('${qrankFile}')`);

// One row per OSM relation. A city can appear as both a locality and a county
// (e.g. Guelph), sometimes with only the county carrying the boundary: keep the
// most specific division, and take the kind from a locality with the same
// Wikidata item when there is one.
await run(`
CREATE OR REPLACE TABLE p AS
WITH loc AS (
  SELECT wikidata, any_value(class) AS class FROM read_parquet(${list(divisions)})
  WHERE subtype = 'locality' AND class IS NOT NULL AND wikidata IS NOT NULL GROUP BY 1
),
ranked AS (
  SELECT d.*, a.w, a.s, a.e, a.n, q.qrank, loc.class AS loc_class,
    row_number() OVER (PARTITION BY d.rel ORDER BY
      list_position(['locality', 'localadmin', 'county', 'region', 'dependency', 'country'], d.subtype)) AS k
  FROM d JOIN a USING (id) LEFT JOIN q USING (wikidata) LEFT JOIN loc USING (wikidata)
  WHERE d.rel IS NOT NULL
)
SELECT * EXCLUDE (k) FROM ranked WHERE k = 1`);

// Point-only cities and towns, unless the same place already has a boundary.
// Their box is a rough guess from population: about 4 km across for a town,
// 50 km for London.
await run(`
INSERT INTO p BY NAME
SELECT d.* EXCLUDE (r), q.qrank, NULL AS loc_class,
  px - r / cos(radians(py)) AS w, py - r AS s, px + r / cos(radians(py)) AS e, py + r AS n
FROM (SELECT *, greatest(2, least(25, 0.008 * sqrt(coalesce(population, 0)))) / 111.0 AS r FROM d) d
LEFT JOIN q USING (wikidata)
WHERE d.rel IS NULL
  AND (d.wikidata IS NULL OR d.wikidata NOT IN (SELECT wikidata FROM p WHERE wikidata IS NOT NULL))
  AND d.id NOT IN (SELECT id FROM p)`);

const reader = await db.runAndReadAll(`
SELECT CASE WHEN rel IS NOT NULL THEN 'r' || rel ELSE 'n' || node END AS osm,
  name, name_en, subtype, coalesce(class, loc_class) AS class,
  hierarchy, population, qrank, w, s, e, n FROM p ORDER BY osm`);
const rows = reader.getRowObjectsJson();
console.log(`${rows.length} places`);

// ---- write shards ----

const round = (x) => Math.round(Number(x) * 1e3) / 1e3;
const qBucket = (q) => (q ? Math.max(1, Math.floor(Math.log10(Number(q)) * 3)) : 0);
const pBucket = (p) => (p ? Math.max(1, Math.floor(Math.log10(Number(p)) * 2)) : 0);
const clean = (s) => String(s).replace(/[\t\n]/g, " ").trim();

const lines = [];
for (const r of rows) {
  const name = clean(r.name_en || r.name);
  // Region and country, enough to tell same-named places apart.
  const context = (r.hierarchy || []).slice(0, -1).map(clean).reverse().slice(-2).join(", ");
  const kind = KINDS.indexOf(r.class && KINDS.includes(r.class) ? r.class : r.subtype);
  const line = [r.osm, name, Math.max(kind, 0), context, [r.w, r.s, r.e, r.n].map(round).join(","), qBucket(r.qrank), pBucket(r.population)].join("\t");
  lines.push(line);
}

// "Municipality of Jasper" is also listed as "Jasper".
const shards = new Map();
for (const line of [...lines, ...shortNameLines(lines)]) {
  const key = nameKey(line.split("\t")[1]);
  if (!key) continue;
  if (!shards.has(key)) shards.set(key, []);
  shards.get(key).push(line);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
let bytes = 0;
const sizes = [];
for (const [key, lines] of [...shards].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const text = lines.join("\n") + "\n";
  writeFileSync(join(outDir, `${key}.tsv`), text);
  bytes += Buffer.byteLength(text);
  sizes.push([key, Buffer.byteLength(text)]);
}
writeFileSync(join(outDir, "index.json"), JSON.stringify({ release, places: rows.length, shards: shards.size }) + "\n");
sizes.sort((a, b) => b[1] - a[1]);
console.log(`${shards.size} shards, ${(bytes / 1e6).toFixed(1)} MB; largest: ${sizes.slice(0, 5).map(([k, b]) => `${k} ${(b / 1e3).toFixed(0)} kB`).join(", ")}`);
