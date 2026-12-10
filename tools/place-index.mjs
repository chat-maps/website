// Writes the place index from place rows, for tools/build-places-osm.mjs:
// one prefixshards file (packages/prefixshards) of index lines, keyed by place name,
// ranked by how well known a place is. See js/core/places.js for the line
// format.
//
// The file is too big for the repo and for the site's static files, so it
// lives in the chat-maps R2 bucket at site/places/places-<hash>.bin (the hash
// is of its bytes, so each build gets its own address), and the pointer
// site/places/latest.json (PLACES in js/core/places.js) points the site at
// the current one. writeIndex uploads them like tools/media.mjs does.

import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { build } from "../packages/prefixshards/src/build.js";
import { KINDS, placeKey } from "../js/core/places.js";
import { shortNameLines } from "./place-names.mjs";
import { PUBLIC, upload } from "./media.mjs";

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
 * The line for a row of the build's place table (tools/build-places-osm.mjs
 * out): { osm, name, name_en, kind, town, region, country, w, s, e, n,
 * qrank, population }.
 */
export function rowLine(r) {
  return placeLine({
    osm: r.osm,
    name: r.name_en || r.name,
    kind: r.kind,
    // Region and country, enough to tell same-named places apart; a park's,
    // ski area's or neighbourhood's town first.
    context: [r.town, r.kind === "region" || r.kind === "country" ? null : r.region, r.kind === "country" ? null : r.country].filter(Boolean).join(", "),
    bbox: [r.w, r.s, r.e, r.n],
    qrank: r.qrank,
    population: r.population,
  });
}

// The rank the index's summaries keep the best of, for short queries:
// js/core/places.js scores by the same buckets.
const rank = (line) => {
  const c = line.split("\t");
  return Number(c[5]) * 10 + Number(c[6]) * 3;
};

/**
 * The index file for these lines.
 * @param {string[]} lines
 * @param {object} info  stored in the file
 * @returns {{bytes: Uint8Array, name: string}}  name: places-<hash>.bin
 */
export function buildIndex(lines, info) {
  // "Municipality of Jasper" is also listed as "Jasper".
  const all = [...lines, ...shortNameLines(lines)];
  const bytes = build(all.map((line) => ({ key: placeKey(line), score: rank(line), data: line })), { meta: { ...info, places: lines.length }, keyOf: placeKey });
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return { bytes, name: `places-${hash}.bin` };
}

/**
 * Write the index file into outDir, with places.json beside it (the pointer
 * to it once published); with upload, also put it in the bucket, then the
 * pointer (site/places/latest.json), which switches the site to it.
 */
export function writeIndex({ bytes, name }, outDir, info, { upload: send = true } = {}) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  writeFileSync(file, bytes);
  console.log(`${file}: ${(bytes.length / 1e6).toFixed(1)} MB`);
  // The pointer to it once published, also beside it, for publishing it
  // another way (the Place index workflow uploads with the bucket's keys).
  const key = `site/places/${name}`;
  const json = JSON.stringify({ url: `${PUBLIC}/${key}`, ...info }, null, 2) + "\n";
  writeFileSync(join(outDir, "places.json"), json);
  if (!send) return file;
  upload(file, key, "application/octet-stream");
  upload(join(outDir, "places.json"), "site/places/latest.json", "application/json");
  console.log(`uploaded ${PUBLIC}/${key}; site/places/latest.json points at it`);
  return file;
}
