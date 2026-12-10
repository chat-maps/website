// Rebuild the published place index from its own rows, with the current
// builder (tools/place-index.mjs buildIndex's settings): for a change to the
// file format or layout, with no need to run the whole OSM build
// (tools/build-places-osm.mjs). The rows, their scores and the file's meta
// stay as they are.
//
//   node tools/relayout-place-index.mjs [--no-upload]
//
// Writes out/places/places-<hash>.bin; with upload, puts it in the bucket and
// points data/places.json at it (tools/place-index.mjs writeIndex).

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as prefixshards from "../packages/prefixshards/src/index.js";
import { build } from "../packages/prefixshards/src/build.js";
import { placeKey } from "../js/core/places.js";
import { localPlacesFetch } from "./local-places.mjs";
import { writeIndex } from "./place-index.mjs";

const pointer = JSON.parse(readFileSync(new URL("../data/places.json", import.meta.url), "utf8"));
const fetch = localPlacesFetch();
const magic = new TextDecoder().decode(await (await fetch(pointer.url, { headers: { Range: "bytes=0-3" } })).arrayBuffer());

if (magic !== "PSHD") throw new Error(`${pointer.url} isn't a prefixshards file`);
const index = await prefixshards.open(pointer.url, { fetch, keyOf: placeKey });
const rows = (await index.rows(index.shards)).map((r) => ({ key: r.key, score: r.score, data: r.text }));
const meta = index.meta;

const bytes = build(rows, { meta, keyOf: placeKey });
const name = `places-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}.bin`;
const { url, ...info } = pointer;
console.log(`${rows.length} rows from ${url.split("/").pop()}`);
writeIndex({ bytes, name }, new URL("../out/places/", import.meta.url).pathname, info, { upload: !process.argv.includes("--no-upload") });
