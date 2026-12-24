// A record's popularity as the build's "@pop" tag (#869: tools/goblin-rs/src/qrank.rs
// pop_tag), in the packs and in the by-kind copy, with QRANK: its wikidata item's rank, so
// pois' popularity (js/sql/reader.js POI_FIELDS.flags) needs no QRank read by area.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
globalThis.postMessage = () => {};
const { openGoblin } = await import("../js/goblin/index.js");
const { poiChunk } = await import("../js/sql/reader.js");
const { filterFor } = await import("../js/map/core/filters.js");

const records = [
  { t: "n", id: 1, tags: { tourism: "museum", name: "Famous", wikidata: "Q42" }, p: [-80.5, 43.5] },
  { t: "n", id: 2, tags: { tourism: "museum", name: "Known", wikidata: "Q7" }, p: [-80.4, 43.5] },
  { t: "n", id: 3, tags: { tourism: "museum", name: "Unranked", wikidata: "Q999" }, p: [-80.3, 43.5] },
  { t: "n", id: 4, tags: { tourism: "museum", name: "No item" }, p: [-80.2, 43.5] },
];
// (Ranks as names' popularity: round(10 · log10(views)). Q42: 30, Q7: 7; Q999 none.)
const QRANK = "Entity,QRank\nQ42,1000\nQ7,5\n";

async function built(withQrank) {
  const dir = mkdtempSync(join(tmpdir(), "pop-"));
  mkdirSync(join(dir, "src/tiles"), { recursive: true });
  writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
  writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
  writeFileSync(join(dir, "qrank.csv"), QRANK);
  const out = join(dir, "out"), env = { ...process.env, JOBS: "1", ...(withQrank ? { QRANK: join(dir, "qrank.csv") } : {}) };
  if (!withQrank) delete env.QRANK;
  goblin(["themed", join(dir, "src"), out], { env, stdio: "ignore" });
  goblin(["kinds", join(dir, "src"), out], { env, stdio: "ignore" });
  const fetch = async (url, opts) => {
    const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  return { dir, fetch };
}
const filter = filterFor(["rules", [{ tourism: "museum" }]]);

test("goblin pop: with QRANK, each record's rank as @pop, in the packs and the copy", async () => {
  const { dir, fetch } = await built(true);
  try {
    for (const copy of [false, true]) {
      const g = await openGoblin("base", { fetch, kinds: copy ? 0 : Infinity, choose: !copy });
      assert.equal(g.info.popularity, "@pop", "the index says so");
      const r = await g.query({ bbox: [-81, 43, -80, 44], filter, points: true, tagsApart: true, copy });
      assert.equal(r.stats.reads.some(([label]) => /\|kb/.test(label)), copy, copy ? "read from the copy" : "from the packs alone");
      const by = Object.fromEntries(r.features.map((f) => [f.tags.name, f]));
      assert.deepEqual(Object.fromEntries(Object.entries(by).map(([n, f]) => [n, f.tags["@pop"]])), { Famous: "30", Known: "7", Unranked: undefined, "No item": undefined }, copy ? "the copy" : "the packs");
      // (pois: popularity from it, << 2 as names' flags; none, 0. Not in its tags.)
      const chunk = poiChunk(Object.values(by), { fields: ["flags", "tags"], ranks: new Map() });
      const text = (c) => new TextDecoder().decode(c.bytes).split("\u0001");
      assert.deepEqual(text(chunk.cols.flags), ["120", "28", "0", "0"]);
      assert.ok(!text(chunk.cols.tags).some((t) => t.includes("@pop")));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("goblin pop: without QRANK, no @pop, and the index doesn't say it has them", async () => {
  const { dir, fetch } = await built(false);
  try {
    const g = await openGoblin("base", { fetch });
    assert.equal(g.info.popularity, undefined);
    const r = await g.query({ bbox: [-81, 43, -80, 44], filter, points: true, tagsApart: true });
    assert.ok(r.features.length === 4 && r.features.every((f) => f.tags["@pop"] === undefined));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
