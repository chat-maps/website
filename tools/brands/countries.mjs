// Countries for the brand scan (tools/brands/scan.mjs), from the boundary
// file (chat-maps/data-places): every administrative boundary with an ISO
// 3166-1 code (ISO3166-1:alpha2, else ISO3166-1) in its tags. A shop's
// country is the smallest of these around it: Réunion (RE), not France (FR).
// The app finds a map's country the same way, from its place's parents in the
// boundary file, so their codes agree (issue #7).
//
//   node tools/brands/countries.mjs boundaries.fgb > countries.geojsonseq
//
// Each outline is cut into pieces of at most 256 points, so testing a point
// against one is quick. Each line is a piece: { type: "Feature", properties:
// { iso, area }, geometry }, area the whole outline's (degrees²), to find the
// smallest. Takes about 20 seconds.
//
// Also writes tools/brands/countries.tsv, "<osm>\t<code>" for each of these
// boundaries, so the app can tell a map's country from its places' parents
// (data/brand-lists.json, js/map/core/brands.js).

import { writeFileSync } from "node:fs";
import { DuckDBInstance } from "@duckdb/node-api";

/** A boundary's OSM tags → its ISO 3166-1 code, if it's an administrative boundary with one. */
export function isoCode(tags) {
  const code = tags["ISO3166-1:alpha2"] || tags["ISO3166-1"];
  return tags.boundary === "administrative" && /^[A-Z]{2}$/.test(code || "") ? code : null;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [, , fgb] = process.argv;
  const db = await (await DuckDBInstance.create(":memory:")).connect();
  await db.run("LOAD spatial");
  await db.run(`CREATE TABLE b AS SELECT osm, tags, geom FROM ST_Read('${fgb.replace(/'/g, "''")}') WHERE tags LIKE '%ISO3166-1%'`);
  const codes = {};
  for (const r of (await db.runAndReadAll("SELECT osm, tags FROM b")).getRowObjectsJson()) {
    const code = isoCode(JSON.parse(r.tags));
    if (code) codes[r.osm] = code;
  }
  const byId = (a, b) => a[0].localeCompare(b[0]);
  writeFileSync(new URL("./countries.tsv", import.meta.url), Object.entries(codes).sort(byId).map((e) => e.join("\t")).join("\n") + "\n");
  await db.run(`CREATE TABLE codes AS SELECT * FROM (VALUES ${Object.entries(codes).map(([osm, c]) => `('${osm}', '${c}')`).join(",")}) t(osm, iso)`);
  const rows = (await db.runAndReadAll(`
SELECT c.iso, ST_Area(b.geom) AS area, ST_AsGeoJSON(unnest(list_transform(ST_Dump(ST_Subdivide(b.geom, 256)), lambda d: d.geom))) AS g
FROM b JOIN codes c USING (osm)`)).getRowObjectsJson();
  process.stderr.write(`${new Set(rows.map((r) => r.iso)).size} countries, ${rows.length} pieces\n`);
  for (const r of rows) process.stdout.write(`{"type":"Feature","properties":{"iso":"${r.iso}","area":${Number(r.area)}},"geometry":${r.g}}\n`);
}
