// pois' rows as the reader makes them (js/sql/reader.js poiChunk), with a feature's tags apart
// from its properties (js/goblin/index.js query's tagsApart), and its last big answers kept
// for a query run again (poisKept): #814.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { poiRows, poiChunk, forTests } = await import("../js/sql/reader.js");
const { fromBin } = await import("../js/sql/shapebin.js");
const { openGoblin } = await import("../js/goblin/index.js");
const { goblin } = await import("./goblin.helper.mjs");

const FIELDS = ["kind", "name", "osm", "flags", "x", "y", "tags", "members", "parents", "junctions", "arms", "shape", "shape_bin", "area"];
const long = Array.from({ length: 100 }, (_, i) => [-80.5 + i * 0.001, 43.4]);
const records = [
  { t: "n", id: 7, tags: { highway: "bus_stop", name: "Café \u{1F68C}" }, p: [-80.41, 43.41] },
  { t: "w", id: 7, tags: { highway: "primary", name: "King Street", wikidata: "Q5" }, g: { type: "LineString", coordinates: long } },
  { t: "w", id: 8, tags: { highway: "pedestrian", area: "yes", "@route": "12" }, g: { type: "Polygon", coordinates: [[[-80.5, 43.4], [-80.49, 43.4], [-80.49, 43.41], [-80.5, 43.4]]] } },
  { t: "w", id: 9, tags: { highway: "service" }, p: [-80.45, 43.45], b: [-80.451, 43.449, -80.449, 43.451] },
  { t: "r", id: 7, tags: { highway: "path", type: "route" }, p: [-80.4, 43.42], b: [-80.41, 43.41, -80.39, 43.43], m: [["w", 7, ""], ["n", 7, "stop"]] },
];
// (Ones enough to be kept.)
for (let i = 0; i < 2500; i++) records.push({ t: "n", id: 1000 + i, tags: { amenity: "bench" }, p: [-80.5 + (i % 50) * 0.001, 43.4 + Math.floor(i / 50) * 0.001] });

async function withGoblin(use) {
  const dir = mkdtempSync(join(tmpdir(), "poirows-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -76, 46], features: records.length }] }));
    goblin(["themed", join(dir, "src"), join(dir, "out")], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    await use(await openGoblin("base", { fetch: async (url, opts) => {
      const all = readFileSync(join(dir, "out", url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    } }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const bbox = [-80.6, 43.3, -80.3, 43.6];
const text = (c, k) => { const t = new TextDecoder(), { bytes, starts } = c.cols[k]; return Array.from({ length: c.n }, (_, i) => t.decode(bytes.subarray(starts[i], starts[i + 1] - 1))); };

test("pois' rows: the same with the tags apart, every field; the build's own marks not in tags", async () => {
  await withGoblin(async (g) => {
    const filter = Object.assign((t) => t.highway !== undefined, { keys: ["highway"] });
    const q = { rules: [{ highway: "*" }], fields: FIELDS, ranks: new Map([[5, 40]]) };
    const ask = async (tagsApart) => (await g.query({ bbox, filter, points: true, members: true, tagsApart })).features;
    const [as, apart] = [await ask(false), await ask(true)];
    assert.equal(as.length, 5); // (node, way and relation 7: three)
    assert.ok(apart.every((f) => f.tags && f.properties.highway === undefined) && as.every((f) => !f.tags));
    const want = poiRows(as, q);
    assert.deepEqual(poiRows(apart, q), want);
    const c = poiChunk(apart, q);
    for (const k of FIELDS) {
      if (k === "x" || k === "y") assert.deepEqual([...c.cols[k]], want.map((r) => r[k]), k);
      else if (k !== "shape_bin") assert.deepEqual(text(c, k), want.map((r) => r[k] ?? ""), k);
    }
    const bin = c.cols.shape_bin, at = c.n + 1;
    for (let i = 0; i < c.n; i++) assert.equal(want[i].shape, bin[i] === bin[i + 1] ? "" : JSON.stringify(fromBin(bin, at + bin[i], at + bin[i + 1])));
    assert.deepEqual(want.filter((r) => r.osm === "w8").map((r) => r.tags), ['{"highway":"pedestrian","area":"yes"}']);
    assert.equal(want.find((r) => r.osm === "w7").flags, String(40 << 2));
  });
});

test("poisKept: an answer again at once, big or small; another's fields, box or tag, read", async () => {
  await withGoblin(async (g) => {
    let n = 0;
    forTests.use({ ...g, query: (o) => (n++, g.query(o)) });
    forTests.forget();
    const q = { rules: [{ amenity: "bench" }], bbox, fields: ["osm", "x", "y"] };
    const a = await forTests.poisKept(q);
    assert.equal(a.chunks[0].n, 2500);
    const was = n;
    assert.equal(await forTests.poisKept({ ...q }), a);
    assert.equal(n, was);
    for (const other of [{ fields: ["osm", "x", "y", "name"] }, { bbox: [-80.6, 43.3, -80.3, 43.59] }, { rules: [{ highway: "*" }] }]) { const at = n; await forTests.poisKept({ ...q, ...other }); assert.ok(n > at, JSON.stringify(other)); }
    assert.equal(forTests.answers.size, 4);
    // (A small one's too, as a join asks: homes round a station.)
    const small = { ...q, bbox: [-80.523, 43.47, -80.52, 43.473] };
    const s1 = await forTests.poisKept(small);
    assert.ok(s1.chunks[0].n < 100, String(s1.chunks[0].n));
    const at = n;
    assert.equal(await forTests.poisKept({ ...small }), s1);
    assert.equal(n, at);
    // (So many at most, the least lately asked for gone.)
    forTests.keep(3);
    await forTests.poisKept(q);
    for (const s of [43.58, 43.57]) await forTests.poisKept({ ...q, bbox: [-80.6, 43.3, -80.3, s] });
    assert.equal(forTests.answers.size, 3);
    assert.equal(await forTests.poisKept(q), a);
    const gone = n;
    await forTests.poisKept(small);
    assert.ok(n > gone);
    forTests.keep(256);
    // (Nor more than so many bytes.)
    forTests.use(g);
    forTests.keepBytes(1000);
    await forTests.poisKept(q);
    assert.ok(!forTests.answers.has(JSON.stringify(q)));
    forTests.keepBytes(64 * 1048576);
    forTests.forget();
  });
});
