// The boundary file's published files (chat-maps/data-places tools/boundaries.mjs) for a test
// FlatGeobuf, by name: boundaries.json, boundaries-<hash>.fgb and .idx. Tiny
// pages, so a lookup has more than one to pick from.
import { readFileSync } from "node:fs";
import { boundaryIndex } from "data-places/boundary-index";

export const FIXTURE = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;

export function boundaryFiles(file = FIXTURE, { pageBytes = 64 } = {}) {
  const { pointer, idx } = boundaryIndex(file, { pageBytes });
  return { pointer, files: { "boundaries.json": new TextEncoder().encode(JSON.stringify(pointer)), [pointer.fgb]: new Uint8Array(readFileSync(file)), [pointer.idx]: idx } };
}
