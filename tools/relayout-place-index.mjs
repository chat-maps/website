// Rebuild the published place index from its own rows, with the current
// builder (tools/place-index.mjs buildIndex's settings): for a change to the
// file format or layout, with no need to run the whole OSM build
// (tools/build-places-osm.mjs). The rows, their scores and the file's meta
// stay as they are. Reads a prefixshards file or an older rangetrie one.
//
//   node tools/relayout-place-index.mjs [--no-upload]
//
// Writes out/places/places-<hash>.bin; with upload, puts it in the bucket and
// points data/places.json at it (tools/place-index.mjs writeIndex).

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as rangetrie from "../packages/rangetrie/src/index.js";
import * as prefixshards from "../packages/prefixshards/src/index.js";
import { build } from "../packages/prefixshards/src/build.js";
import { placeKey } from "../js/core/places.js";
import { localPlacesFetch } from "./local-places.mjs";
import { writeIndex } from "./place-index.mjs";

const pointer = JSON.parse(readFileSync(new URL("../data/places.json", import.meta.url), "utf8"));
const fetch = localPlacesFetch();
const magic = new TextDecoder().decode(await (await fetch(pointer.url, { headers: { Range: "bytes=0-3" } })).arrayBuffer());

let rows;
let meta;
if (magic === "PSHD") {
  const index = await prefixshards.open(pointer.url, { fetch, keyOf: placeKey });
  rows = (await index.rows(index.shards)).map((r) => ({ key: r.key, score: r.score, data: r.text }));
  meta = index.meta;
} else {
  const index = await rangetrie.open(pointer.url, { fetch });
  // Every row once: all of a leaf's, and of a branching block only those whose
  // key is exactly its prefix (the rest are copies of rows further down).
  rows = [];
  const walk = async (block, prefix) => {
    for (const r of block.records) if (block.leaf || r.suffix === "") rows.push({ key: prefix + r.suffix, score: r.score, data: r.data });
    for (const c of block.children.values()) await walk(await index.block(c.offset, c.length), prefix + c.label);
  };
  await walk(index.root, "");
  if (rows.length !== index.info.records) throw new Error(`read ${rows.length} rows, the file has ${index.info.records}`);
  meta = index.meta;
}

const bytes = build(rows, { meta, keyOf: placeKey });
const name = `places-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.bin`;
const { url, ...info } = pointer;
console.log(`${rows.length} rows from ${url.split("/").pop()}`);
writeIndex({ bytes, name }, new URL("../out/places/", import.meta.url).pathname, info, { upload: !process.argv.includes("--no-upload") });
