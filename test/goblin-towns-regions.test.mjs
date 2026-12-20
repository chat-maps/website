// Towns' regions and countries (#561): goblin-rs names gives each town the admin_level 4
// and 2 boundaries it's in (their shapes the sidecar's, SIDECAR, #646),
// else the nearest within 50 km, else none; read back as the browser reads the towns table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openNames } from "../js/goblin/names.js";
import { goblin } from "./goblin.helper.mjs";

test("goblin names: a town's region and country", async () => {
  const dir = mkdtempSync(join(tmpdir(), "townregions-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    // A province of 4000 points (a huge shape: its tile's, apart), named in English too; a
    // small country (a record's, border_type and all, as half the planet's are); and towns in both, near the province only, and in neither.
    const ring = [];
    for (let i = 0; i < 4000; i++) { const a = (i / 4000) * 2 * Math.PI; ring.push([-80.5 + 0.6 * Math.cos(a), 43.5 + 0.4 * Math.sin(a)]); }
    ring.push(ring[0]);
    const admin = (level, tags) => ({ boundary: "administrative", admin_level: level, ...tags });
    const rs = [
      { t: "r", id: 1, tags: admin("4", { name: "Grande Province", "name:en": "Big Province" }), p: [-80.5, 43.5], b: [-81.1, 43.1, -79.9, 43.9], g: { type: "Polygon", coordinates: [ring] } },
      { t: "r", id: 2, tags: admin("2", { name: "Smallland", type: "boundary", border_type: "nation" }), p: [-81, 43.5], g: { type: "Polygon", coordinates: [[[-82, 42], [-80.5, 42], [-80.5, 45], [-82, 45], [-82, 42]]] } },
      // A border line (#583: France–Germany's), smaller than the country, around Midton: not an area.
      { t: "r", id: 3, tags: admin("2", { name: "Smallland - Otherland", type: "multilinestring", border_type: "nation" }), p: [-80.6, 43.5], g: { type: "Polygon", coordinates: [[[-80.7, 43.4], [-80.5, 43.4], [-80.5, 43.6], [-80.7, 43.6], [-80.7, 43.4]]] } },
      { t: "n", id: 10, tags: { place: "town", name: "Midton" }, p: [-80.6, 43.5] },
      { t: "n", id: 11, tags: { place: "hamlet", name: "Edgeham" }, p: [-79.75, 43.5] },
      { t: "n", id: 12, tags: { place: "village", name: "Farville" }, p: [-79.05, 43.5] },
    ];
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(rs)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: rs.length }] }));
    const out = join(dir, "out"), names = join(dir, "names");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" } });
    // (#646: the packs keep no relation's shape: the boundaries' are the sidecar's.)
    assert.equal(JSON.parse(readFileSync(join(out, "index.json"))).tiles[0].big, 0, "no relation's huge shape in the packs");
    goblin(["names", out, names], { stdio: "ignore", env: { ...process.env, SIDECAR: join(dir, "src") } });
    const fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("file:")) return new Response(readFileSync(new URL(u)));
      const bytes = readFileSync(join(names, u.slice("names://x/".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || "");
      return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
    };
    const ix = await openNames("names://x", { fetch });
    const towns = (await ix.search("towns", "", { area: "", maxBlocks: 1e9 })).rows;
    const of = (name) => { const t = towns.find((x) => x.name === name); return [t.region, t.country]; };
    assert.deepEqual(of("Midton"), ["Big Province", "Smallland"]);
    // (About 12 km past the province's edge, 60 km past the country's.)
    assert.deepEqual(of("Edgeham"), ["Big Province", ""]);
    assert.deepEqual(of("Farville"), ["", ""]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
