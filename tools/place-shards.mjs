// Writes the place index (data/places/) from place rows: one file per
// 2-letter name prefix plus index.json. Shared by tools/build-places-osm.mjs
// (OSM, in use) and tools/build-places.mjs (the earlier Overture build). See
// js/core/places.js for the line format.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nameKey, KINDS } from "../js/core/places.js";
import { shortNameLines } from "./place-names.mjs";

const round = (x) => Math.round(Number(x) * 1e3) / 1e3;
const qBucket = (q) => (q ? Math.max(1, Math.floor(Math.log10(Number(q)) * 3)) : 0);
const pBucket = (p) => (p ? Math.max(1, Math.floor(Math.log10(Number(p)) * 2)) : 0);
const clean = (s) => String(s).replace(/[\t\n]/g, " ").trim();

/**
 * One index line.
 * @param {object} r  { osm, name, kind (one of KINDS), context, bbox [w,s,e,n], qrank, population }
 */
export function placeLine(r) {
  const kind = Math.max(KINDS.indexOf(r.kind), 0);
  return [r.osm, clean(r.name), kind, clean(r.context || ""), r.bbox.map(round).join(","), qBucket(r.qrank), pBucket(r.population)].join("\t");
}

/**
 * Write the shards for these index lines into outDir, replacing what's there.
 * @param {string[]} lines
 * @param {string} outDir
 * @param {object} info  written to index.json along with the counts
 */
export function writeShards(lines, outDir, info) {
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
  for (const [key, list] of [...shards].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const text = list.join("\n") + "\n";
    writeFileSync(join(outDir, `${key}.tsv`), text);
    bytes += Buffer.byteLength(text);
    sizes.push([key, Buffer.byteLength(text)]);
  }
  writeFileSync(join(outDir, "index.json"), JSON.stringify({ ...info, places: lines.length, shards: shards.size }) + "\n");
  sizes.sort((a, b) => b[1] - a[1]);
  console.log(`${shards.size} shards, ${(bytes / 1e6).toFixed(1)} MB; largest: ${sizes.slice(0, 5).map(([k, b]) => `${k} ${(b / 1e3).toFixed(0)} kB`).join(", ")}`);
}
