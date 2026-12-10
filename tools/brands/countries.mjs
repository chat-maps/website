// Countries for the brand scan (tools/brands/scan.mjs), from OpenStreetMap:
// every administrative boundary with an ISO 3166-1 code (ISO3166-1:alpha2,
// else ISO3166-1), with its outline from the boundary file
// (tools/boundaries.mjs). A shop's country is the smallest of these around
// it: Réunion (RE), not France (FR). The app finds a map's country the same
// way, from its place's parents in the boundary file, so their codes agree
// (issue #7).
//
//   node tools/brands/countries.mjs chatmaps-areas.osm.pbf boundaries.fgb > countries.geojsonseq
//
// The .pbf is the place build's extract (tools/build-places-osm.mjs), for the
// codes; osmium on the PATH, or in OSMIUM. Each outline is cut into pieces of
// at most 256 points, so testing a point against one is quick. Each line is a
// piece: { type: "Feature", properties: { iso, area }, geometry }, area the
// whole outline's (degrees²), to find the smallest. Takes about 2 minutes.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

/** OPL relation lines → { "r123": "FR" }: administrative boundaries with a code, not the EU's. */
export function isoCodes(opl) {
  const codes = {};
  for (const line of opl.split("\n")) {
    if (!line.startsWith("r")) continue;
    const tags = {};
    for (const kv of / T(\S*)/.exec(line)?.[1].split(",") || []) {
      const i = kv.indexOf("=");
      // OPL escapes as %hex%.
      const dec = (s) => s.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
      if (i > 0) tags[dec(kv.slice(0, i))] = dec(kv.slice(i + 1));
    }
    const code = tags["ISO3166-1:alpha2"] || tags["ISO3166-1"];
    if (tags.boundary === "administrative" && /^[A-Z]{2}$/.test(code || "")) codes[line.split(" ", 1)[0]] = code;
  }
  return codes;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [, , pbf, fgb] = process.argv;
  const osmium = process.env.OSMIUM || "osmium";
  const tmp = mkdtempSync(join(tmpdir(), "countries-"));
  try {
    const iso = join(tmp, "iso.osm.pbf");
    execFileSync(osmium, ["tags-filter", "-R", pbf, "r/ISO3166-1:alpha2", "r/ISO3166-1", "-O", "-o", iso]);
    const codes = isoCodes(execFileSync(osmium, ["cat", iso, "-f", "opl"], { maxBuffer: 1 << 26 }).toString());
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    await db.run("LOAD spatial");
    await db.run(`CREATE TABLE codes AS SELECT * FROM (VALUES ${Object.entries(codes).map(([osm, c]) => `('${osm}', '${c}')`).join(",")}) t(osm, iso)`);
    const rows = (await db.runAndReadAll(`
SELECT c.iso, ST_Area(b.geom) AS area, ST_AsGeoJSON(unnest(list_transform(ST_Dump(ST_Subdivide(b.geom, 256)), lambda d: d.geom))) AS g
FROM ST_Read('${fgb.replace(/'/g, "''")}') b JOIN codes c USING (osm)`)).getRowObjectsJson();
    const found = new Set(rows.map((r) => r.iso));
    const missing = [...new Set(Object.values(codes))].filter((c) => !found.has(c)).sort();
    process.stderr.write(`${found.size} countries, ${rows.length} pieces; no outline for ${missing.join(" ") || "none"}\n`);
    for (const r of rows) process.stdout.write(`{"type":"Feature","properties":{"iso":"${r.iso}","area":${Number(r.area)}},"geometry":${r.g}}\n`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
