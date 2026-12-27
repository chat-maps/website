import { test } from "node:test";
import assert from "node:assert/strict";
import { boundaryFiles } from "./boundaryfiles.mjs";

// A stand-in for js/map/core/gobworker.js: the first query finds the archive replaced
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
  const { fetchOutline } = await import("../js/map/core/data.js");
  const g = await fetchOutline({ osm: "r104981", bbox: [6.77, 46.2, 6.87, 46.29] }, { fetch: offline });
  assert.equal(g?.type, "Polygon");
  assert.deepEqual(seen, ["open", "tileCount", "query", "open fresh", "query"]);
});

// The boundary file unreachable: outlines come from the tiles.
const offline = async () => { throw new Error("offline"); };

// The boundary file (issue #67), served from test/fixtures with byte ranges.
const { files } = boundaryFiles();
const asked = [];
const served = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  asked.push(m ? `${String(url).split("/").pop()} ${m[1]}-${m[2]}` : String(url));
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};

test("an outline comes from the boundary file when it has the place, in a few small reads, without the tiles", async () => {
  const { fetchOutline } = await import("../js/map/core/data.js");
  const before = seen.length;
  const g = await fetchOutline({ osm: "r1", bbox: [0, 0, 1, 1] }, { fetch: served });
  assert.equal(g.type, "Polygon");
  assert.equal(g.coordinates.length, 2, "with its hole");
  assert.deepEqual(g.coordinates[0][0], [0, 0]);
  assert.equal(seen.length, before, "no tiles read");
  assert.ok(asked.every((a) => !a.endsWith(".fgb")), "only byte ranges of the big file");
  // Another place: the index and header are open already.
  const n = asked.length;
  assert.equal((await fetchOutline({ osm: "w2", bbox: [0.5, 0.5, 0.8, 0.8] }, { fetch: served })).type, "MultiPolygon");
  assert.ok(asked.length - n <= 3, `${asked.length - n} reads`);
});

test("a point (a continent's, #1315): its outline from the boundary file if it has one, never the tiles", async () => {
  const { fetchOutline } = await import("../js/map/core/data.js");
  const before = seen.length;
  assert.equal(await fetchOutline({ osm: "n999", bbox: [0, 0, 1, 1] }, { fetch: served }), null);
  assert.equal(seen.length, before, "no tiles read");
});

test("a place the boundary file hasn't got, or a server without byte ranges: the tiles", async () => {
  const { fetchOutline } = await import("../js/map/core/data.js");
  const before = seen.length;
  assert.equal((await fetchOutline({ osm: "r999", bbox: [0, 0, 1, 1] }, { fetch: served }))?.type, "Polygon");
  assert.ok(seen.length > before, "read from the tiles");
  const noRanges = async (url) => new Response(files[String(url).split("/").pop()] || "", { status: 200 });
  const again = seen.length;
  assert.equal((await fetchOutline({ osm: "r1", bbox: [0, 0, 1, 1] }, { fetch: noRanges }))?.type, "Polygon");
  assert.ok(seen.length > again, "read from the tiles");
});

test("the progress line says when tiles come from the cache, not downloaded", async () => {
  const { progressDetail } = await import("../js/map/core/data.js");
  const at = (done, bytes, downloaded, phase = "tiles") => progressDetail({ phase, done, total: 40, bytes, downloaded });
  assert.equal(at(0, 0, 0), "tile 0 of 40");
  // All in this browser already (a reload, the same nightly build): nothing downloaded.
  assert.equal(at(3, 5e6, 0), "tile 3 of 40 · from cache");
  // A new build or a new area: downloaded.
  assert.equal(at(3, 5e6, 5e6), "tile 3 of 40 · 5.0 MB downloaded");
  assert.equal(at(3, 5e6, 1.2e6), "tile 3 of 40 · 1.2 MB downloaded, 3.8 MB from cache");
  assert.equal(at(3, 5e6, 20e3), "tile 3 of 40 · 0.1 MB downloaded, 5.0 MB from cache"); // a little is still "some"
  // Shapes may download tiles beyond the query's own.
  assert.equal(at(2, 5e6, 7e6, "relations"), "assembling shape 2 of 40 · 7.0 MB downloaded");
});

test("layers read at once: one progress line, their tiles summed, then their shapes", async () => {
  const { combinedProgress, progressDetail } = await import("../js/map/core/data.js");
  const p = (phase, done, total, bytes = 0, downloaded = 0) => ({ phase, done, total, bytes, downloaded });
  // Not whichever layer spoke last.
  assert.equal(progressDetail(combinedProgress([p("tiles", 140, 173, 3e6, 3e6), p("tiles", 30, 173, 1e6, 1e6), null], [null, null, null])), "tile 170 of 346 · 4.0 MB downloaded");
  // One still reading tiles: tiles.
  assert.equal(progressDetail(combinedProgress([p("tiles", 173, 173), p("tiles", 100, 173)], [p("relations", 2, 9), null])), "tile 273 of 346");
  // All read: the shapes.
  assert.equal(progressDetail(combinedProgress([p("tiles", 173, 173), p("tiles", 173, 173)], [p("relations", 2, 9, 5e6, 5e6), null])), "assembling shape 2 of 9 · 5.0 MB downloaded");
});

test("layers read at once: their tiles, then what they're doing", async () => {
  const { layersDetail } = await import("../js/map/core/data.js");
  const p = (done, total) => ({ phase: "tiles", done, total, bytes: 0, downloaded: 0 });
  // One still reading: its tiles count.
  assert.equal(layersDetail([p(173, 173), p(90, 173)], [null, null], ["finding outlines", true]), "tile 263 of 346");
  // One not begun: still the tiles.
  assert.equal(layersDetail([p(173, 173), null], [null, null], ["finding outlines", true]), "tile 173 of 173");
  // All read: what those not done are doing.
  assert.equal(layersDetail([p(173, 173), p(173, 173), p(173, 173)], [null, null, null], ["finding outlines", "finding where lifts arrive", null]), "finding outlines · finding where lifts arrive");
  assert.equal(layersDetail([p(173, 173), p(173, 173)], [null, null], ["finding outlines", "finding outlines"]), "finding outlines");
});

test("the session's downloads: added up, and told as they grow (#274)", async () => {
  const { sessionDownloads, takeTraffic, count } = await import("../js/map/core/data.js");
  let told = null;
  const before = sessionDownloads((t) => { told = t; });
  // Downloaded (one of them in 2 requests), from a cache, and the same piece twice in one query's reads: once.
  count({ stats: { reads: [["a", 100, true], ["b", 50, false], ["a", 100, true], ["c", 10, true, 2]] } });
  assert.deepEqual(sessionDownloads(), { bytes: before.bytes + 110, requests: before.requests + 3 });
  assert.deepEqual(told, sessionDownloads());
  takeTraffic();
  // Downloaded again later (gone from the caches): again.
  count({ stats: { reads: [["a", 100, true]] } });
  assert.deepEqual(sessionDownloads(), { bytes: before.bytes + 210, requests: before.requests + 4 });
  takeTraffic();
});

test("too large: over 150 tiles, and on the goblin sidecar over 100 MB too", async () => {
  const { tooLarge } = await import("../js/map/core/data.js");
  assert.equal(tooLarge(85), false); // London
  assert.equal(tooLarge(173), true); // Utah, from the GOB
  assert.equal(tooLarge(173, 43e6), false); // Utah, from the goblin sidecar
  assert.equal(tooLarge(868, 267e6), true); // California
  assert.equal(tooLarge(15, 500e6), false); // (never fewer tiles than allowed before)
});

test("a name's layer: of the kind it says (the park, not its station), else the commonest", async () => {
  const { namedLayer } = await import("../js/map/core/data.js");
  const f = (type, props) => ({ properties: { "@type": type, "@id": 1, ...props } });
  const hits = [
    f("way", { leisure: "park", name: "Victoria Park" }),
    f("node", { railway: "station", name: "Victoria Park" }),
    f("node", { place: "neighbourhood", name: "Victoria Park Heritage District" }),
    f("way", { playground: "splash_pad", name: "Victoria Park Splash Pad" }),
  ];
  assert.deepEqual(namedLayer("victoria park", hits, { like: [{ leisure: "park" }] }).tags, { leisure: "park", name: "Victoria Park" });
  assert.equal(namedLayer("victoria park", hits).count, 2); // (the two of no kind)
});
