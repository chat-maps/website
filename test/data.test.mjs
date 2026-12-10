import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { idIndex } from "../tools/boundaries.mjs";

// A stand-in for js/core/gobworker.js: the first query finds the archive replaced
// by a newer nightly build; after an open with fresh: true, queries work.
const seen = [];
globalThis.Worker = class {
  constructor() { this.build = 1; }
  postMessage(m) {
    seen.push(m.op === "open" ? `open${m.fresh ? " fresh" : ""}` : m.op);
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") { if (m.fresh) this.build = 2; return reply({ result: { guid: `build${this.build}` } }); }
    if (m.op === "tileCount") return reply({ result: 4 });
    if (m.op === "query") {
      if (this.build === 1) return reply({ error: { name: "GobChangedError", message: "replaced", changed: true } });
      return reply({ result: { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } }] } });
    }
  }
};

test("a newer nightly build going live mid-session: queries other than layers (an outline here) reopen the archive and try again", async () => {
  const { fetchOutline } = await import("../js/core/data.js");
  const g = await fetchOutline({ osm: "r104981", bbox: [6.77, 46.2, 6.87, 46.29] }, { fetch: offline });
  assert.equal(g?.type, "Polygon");
  assert.deepEqual(seen, ["open", "tileCount", "query", "open fresh", "query"]);
});

// The boundary file unreachable: outlines come from the tiles.
const offline = async () => { throw new Error("offline"); };

// The boundary file (issue #67), served from test/fixtures with byte ranges.
const fgbFile = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;
const files = { "boundaries.fgb": new Uint8Array(readFileSync(fgbFile)), "boundaries.ids": idIndex(fgbFile) };
const asked = [];
const served = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  asked.push(m ? `${String(url).split("/").pop()} ${m[1]}-${m[2]}` : String(url));
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};

test("an outline comes from the boundary file when it has the place, in a few small reads, without the tiles", async () => {
  const { fetchOutline } = await import("../js/core/data.js");
  const before = seen.length;
  const g = await fetchOutline({ osm: "r1", bbox: [0, 0, 1, 1] }, { fetch: served });
  assert.equal(g.type, "Polygon");
  assert.equal(g.coordinates.length, 2, "with its hole");
  assert.deepEqual(g.coordinates[0][0], [0, 0]);
  assert.equal(seen.length, before, "no tiles read");
  assert.ok(asked.every((a) => !a.endsWith("boundaries.fgb")), "only byte ranges of the big file");
  // Another place: the index and header are open already.
  const n = asked.length;
  assert.equal((await fetchOutline({ osm: "w2", bbox: [0.5, 0.5, 0.8, 0.8] }, { fetch: served })).type, "MultiPolygon");
  assert.ok(asked.length - n <= 3, `${asked.length - n} reads`);
});

test("a place the boundary file hasn't got, or a server without byte ranges: the tiles", async () => {
  const { fetchOutline } = await import("../js/core/data.js");
  const before = seen.length;
  assert.equal((await fetchOutline({ osm: "r999", bbox: [0, 0, 1, 1] }, { fetch: served }))?.type, "Polygon");
  assert.ok(seen.length > before, "read from the tiles");
  const noRanges = async (url) => new Response(files[String(url).split("/").pop()] || "", { status: 200 });
  const again = seen.length;
  assert.equal((await fetchOutline({ osm: "r1", bbox: [0, 0, 1, 1] }, { fetch: noRanges }))?.type, "Polygon");
  assert.ok(seen.length > again, "read from the tiles");
});
