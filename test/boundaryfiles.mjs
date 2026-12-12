// The boundary file's published files (built by chat-maps/data-places) for
// the test FlatGeobuf, by name: boundaries.json, boundaries-<hash>.fgb and
// .idx. The pointer and id index were made from it once, with tiny pages
// (64 bytes), so a lookup has more than one to pick from; remake them if the
// fixture changes (data-places' tools/boundaries.mjs boundaryIndex).
import { readFileSync } from "node:fs";

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

export function boundaryFiles() {
  const json = fixture("boundaries-sample.json");
  const pointer = JSON.parse(new TextDecoder().decode(json));
  return { pointer, files: { "boundaries.json": json, [pointer.fgb]: fixture("boundaries-sample.fgb"), [pointer.idx]: fixture("boundaries-sample.idx") } };
}
