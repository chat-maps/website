import { test } from "node:test";
import assert from "node:assert/strict";
import { boundaryOf, neighbourCandidates } from "../js/core/boundaries.js";
import { boundaryFiles } from "./boundaryfiles.mjs";

// The boundary file (issue #67) from test/fixtures, with byte ranges: Square
// (r1) and East (r4) share a border, inside Région (r3).
const { files } = boundaryFiles();
const served = async (url, opts = {}) => {
  const bytes = files[String(url).split("/").pop()];
  const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
  if (!bytes) return new Response("", { status: 404 });
  return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
};
const opts = { fetch: served, base: "http://test/" };

test("a place's feature by id: its outline and what's around it", async () => {
  const f = await boundaryOf("r1", opts);
  assert.equal(f.properties.name, "Square");
  assert.deepEqual(JSON.parse(f.properties.neighbours), ["r4"]);
  assert.equal(await boundaryOf("r999", opts), null);
});

test("routes cut by the edge are offered the area's neighbours, from the boundary file, not those already in it", async () => {
  const c = await neighbourCandidates([{ osm: "r1" }], opts);
  assert.deepEqual(c.map((x) => [x.osm, x.name, x.kind]), [["r4", "East", "admin"]]);
  assert.deepEqual(c[0].bbox, [1, 0, 2, 1]);
  assert.equal(c[0].geometry.type, "Polygon");
  assert.deepEqual(await neighbourCandidates([{ osm: "r1" }, { osm: "r4" }], opts), []);
  // A place the file hasn't got (a town known only as a point): look them up as before.
  assert.equal(await neighbourCandidates([{ osm: "n5" }], opts), null);
});

// A server whose files can change under a reader: a new build going out.
function liveServer(initial) {
  let current = { ...initial };
  const asked = [];
  const fetch = async (url, opts = {}) => {
    const name = String(url).split("/").pop();
    asked.push(name);
    const bytes = current[name];
    const m = /bytes=(\d+)-(\d+)/.exec(opts.headers?.Range || "");
    if (!bytes) return new Response("", { status: 404 });
    return m ? new Response(bytes.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(bytes);
  };
  return { fetch, asked, set: (files) => (current = { ...files }) };
}

// The same features published as another build (another version, other names).
function rebuilt(pointer, files, version) {
  const p = { ...pointer, version, fgb: `boundaries-${version}.fgb`, idx: `boundaries-${version}.idx` };
  return { "boundaries.json": new TextEncoder().encode(JSON.stringify(p)), [p.fgb]: files[pointer.fgb], [p.idx]: files[pointer.idx] };
}

test("a new build out while a page holds the old pointer (its files deleted): the pointer is read again", async () => {
  const { pointer, files } = boundaryFiles();
  const live = liveServer(files);
  const o = { fetch: live.fetch, base: "http://live/" };
  assert.equal((await boundaryOf("r1", o)).properties.name, "Square");
  live.set(rebuilt(pointer, files, "bbbbbbbbbbbbbbbb"));
  live.asked.length = 0;
  assert.equal((await boundaryOf("r4", o)).properties.name, "East");
  assert.equal(live.asked.filter((n) => n === "boundaries.json").length, 1, "read again once");
  assert.ok(live.asked.some((n) => n.includes("bbbbbbbbbbbbbbbb")), "from the new build");
});

test("bytes that aren't the place asked for (an index and file out of step): an error, not another place's outline", async () => {
  const { pointer, files } = boundaryFiles();
  // r1's line pointing at r4's bytes.
  const lines = new TextDecoder().decode(files[pointer.idx]).split("\n");
  const r4 = lines.find((l) => l.startsWith("r4\t")).split("\t");
  const idx = new TextEncoder().encode(lines.map((l) => (l.startsWith("r1\t") ? ["r1", r4[1], r4[2]].join("\t").padEnd(l.length, " ") : l)).join("\n"));
  const live = liveServer({ ...files, [pointer.idx]: idx });
  await assert.rejects(boundaryOf("r1", { fetch: live.fetch, base: "http://skewed/" }), /r1 read as r4/);
  assert.equal(live.asked.filter((n) => n === "boundaries.json").length, 2, "the pointer read again before giving up");
});

test("opening the file reads its header, not the spatial index after it (40 MB in the real one)", async () => {
  const { pointer, files } = boundaryFiles();
  const reads = [];
  const fetch = async (url, o = {}) => {
    const name = String(url).split("/").pop();
    const m = /bytes=(\d+)-(\d+)/.exec(o.headers?.Range || "");
    if (name === pointer.fgb) reads.push([+m[1], +m[2]]);
    return m ? new Response(files[name].subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(files[name]);
  };
  assert.equal((await boundaryOf("r4", { fetch, base: "http://header/" })).properties.name, "East");
  const [first] = reads;
  assert.equal(first[0], 0);
  assert.ok(first[1] + 1 < pointer.featuresStart, `read ${first[1] + 1} bytes; the features start at ${pointer.featuresStart}`);
});
