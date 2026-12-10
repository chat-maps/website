import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { idIndex } from "../tools/boundaries.mjs";

// A stand-in for js/core/gobworker.js. The box's tiles hold boundary
// relations r1 (in the boundary file), r5 (a ward it hasn't got) and r6 (a
// protected area it hasn't got).
const queries = [];
const rel = (id, tags, geometry = null) => ({ type: "Feature", id: `relation/${id}`, properties: { ...tags, "@type": "relation", "@id": id }, geometry });
const square = { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] };
globalThis.Worker = class {
  postMessage(m) {
    const reply = (r) => queueMicrotask(() => this.onmessage({ data: { id: m.id, ...r } }));
    if (m.op === "open") return reply({ result: { guid: "build" } });
    if (m.op !== "query") return reply({ result: 1 });
    const { filter, relations, maxExtraTiles } = m.q;
    queries.push({ filter, relations, maxExtraTiles });
    const features = {
      hereAreas: [
        rel(1, { boundary: "administrative", admin_level: "8", name: "Square", website: "https://square.example" }),
        rel(5, { boundary: "administrative", admin_level: "10", name: "Ward 5" }),
        rel(6, { boundary: "protected_area", name: "Reserve" }),
      ],
      relations: [rel(5, { boundary: "administrative", admin_level: "10", name: "Ward 5" }, square)],
      hereBounds: [rel(1, { boundary: "administrative", admin_level: "8", name: "Square" }, square)],
    }[filter[0]];
    reply({ result: { type: "FeatureCollection", features: features.filter((f) => relations !== "tags" || !f.geometry) } });
  }
};

const fgbFile = new URL("./fixtures/boundaries-sample.fgb", import.meta.url).pathname;
const files = { "boundaries.fgb": new Uint8Array(readFileSync(fgbFile)), "boundaries.ids": idIndex(fgbFile) };
const served = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};

test("what's here: boundaries found in the box's tiles with their OSM tags, outlines from the boundary file; the rest from the tiles", async () => {
  const { boundariesIn } = await import("../js/core/data.js");
  queries.length = 0;
  const fs = await boundariesIn([0.4, 0.4, 0.41, 0.41], { fetch: served });
  const byId = Object.fromEntries(fs.map((f) => [f.id, f]));
  assert.deepEqual(Object.keys(byId).sort(), ["relation/1", "relation/5"]);
  // r1: every OSM tag, the file's outline (with its hole).
  assert.equal(byId["relation/1"].properties.website, "https://square.example");
  assert.equal(byId["relation/1"].geometry.type, "Polygon");
  assert.equal(byId["relation/1"].geometry.coordinates.length, 2);
  // r5: put together from the tiles, just it; r6, a park the file hasn't got: left out.
  assert.deepEqual(byId["relation/5"].geometry, square);
  assert.deepEqual(queries, [
    { filter: ["hereAreas"], relations: "tags", maxExtraTiles: 0 },
    { filter: ["relations", [5]], relations: undefined, maxExtraTiles: 32 },
  ]);
});

test("what's here: the boundary file unreadable, boundaries come from the tiles as before", async () => {
  const { boundariesIn } = await import("../js/core/data.js");
  queries.length = 0;
  const fs = await boundariesIn([0.4, 0.4, 0.41, 0.41], { fetch: async () => { throw new Error("offline"); } });
  assert.deepEqual(fs.map((f) => f.id), ["relation/1"]);
  assert.deepEqual(queries.map((q) => q.filter[0]), ["hereAreas", "hereBounds"]);
});
