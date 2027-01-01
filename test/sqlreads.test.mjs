// SPDX-License-Identifier: AGPL-3.0-only
// What a query's reads went on: the engine's huge shapes, by what became of them, and
// Details' lines of them (js/sqlpage/reads.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openEngine } from "../js/sqlwasm/engine.js";
import { readLines } from "../js/sqlpage/reads.js";
import { served } from "./goblin.helper.mjs";

const kB = (b) => `${b} B`;
const none = { n: 0, bytes: 0, top: [] };

test("Details' lines of a query's reads: the most bytes first, the rest last counted", () => {
  const missed = { n: 1110, bytes: 900, top: [["France", 300], ["Russia", 200], ["Chile", 100]] }, used = { n: 1, bytes: 50, top: [["Ontario", 50]] };
  assert.deepEqual(readLines({ needed: none, missed, used }, 1050, kB), [
    "900 B: 1,110 huge shapes that didn't match (France 300 B, Russia 200 B, Chile 100 B, and 1,107 more)",
    "100 B: everything else read",
    "50 B: 1 huge shape used (Ontario)",
  ]);
  assert.deepEqual(readLines({ needed: missed, missed: none, used: none }, 70, kB).map((l) => l.split(" (")[0]), ["900 B: 1,110 huge shapes needed, and not read", "70 B: everything else read"]);
  // (No huge shape: nothing to say. Nor of an engine that failed.)
  for (const s of [{ needed: none, missed: none, used: none }, null, undefined]) assert.deepEqual(readLines(s, 1050, kB), []);
});

test("the engine's huge shapes: used, read for nothing, and needed", async () => {
  const round = (x, y, r) => Array.from({ length: 4001 }, (_, i) => [x + 2 * r * Math.cos((i % 4000) / 2000 * Math.PI), y + r * Math.sin((i % 4000) / 2000 * Math.PI)]);
  const lake = (id, name, x, r) => ({ t: "w", id, tags: { natural: "water", ...(name && { name }) }, p: [x, 43.4], b: [x - 2 * r, 43.4 - r, x + 2 * r, 43.4 + r], g: { type: "Polygon", coordinates: [round(x, 43.4, r)] } });
  const b = await served([{ tip: 1, zoom: 8, bbox: [-81.5625, 43.06889, -80.15625, 44.08758], records: [lake(1, "Big Lake", -80.4, 0.01), lake(2, null, -80.41, 0.012), { t: "n", id: 3, tags: { amenity: "cafe" }, p: [-80.4, 43.4] }] }]);
  try {
    const wasm = new WebAssembly.Module(readFileSync(new URL("../js/sqlwasm/furfle_sql.wasm", import.meta.url)));
    // (over: a read of so many bytes is refused, as one past the budget is.)
    const engine = (over = -1) => openEngine(wasm, (wants) => wants.map(([file, at, n]) => {
      if (n === over) throw new Error("over budget: it is");
      const all = readFileSync(join(b.dir, file));
      return n === null ? all : all.subarray(at, at + n);
    }));
    // (In the first lake; in the second's box, but not in it.)
    const q = `select osm from pois where intersects(shape, '{"type":"Point","coordinates":[-80.39,43.408]}')`;
    const e = engine();
    assert.deepEqual(e.query(q).rows, [["w1"]]);
    const { needed, missed, used } = e.shapes();
    assert.deepEqual(needed, none);
    assert.deepEqual([used.n, used.top], [1, [["Big Lake", used.bytes]]]);
    assert.deepEqual([missed.n, missed.top], [1, [["w2", missed.bytes]]]);
    assert.ok(used.bytes > 1000 && missed.bytes > 1000);
    // Read already: not said of the next query, which reads neither.
    e.query(`${q} and osm > ''`);
    assert.deepEqual(e.shapes(), { needed: none, missed: none, used: none });
    // A shape read by itself: used.
    const alone = engine();
    alone.query("select shape from pois where osm = 'w1'");
    assert.deepEqual(alone.shapes(), { needed: none, missed: none, used });
    // Refused: both were needed.
    const stopped = engine(missed.bytes);
    assert.throws(() => stopped.query(q), /over budget/);
    assert.deepEqual([stopped.shapes().needed.n, stopped.shapes().needed.bytes, stopped.shapes().used], [2, used.bytes + missed.bytes, none]);
  } finally { b.close(); }
});

// Huge shapes in runs (#1361: tools/goblin-rs/src/runs.rs): whether one meets a place told by its runs
// round there, as by all of it.
test("a huge shape in runs: whether it's in a place, as by all of it, for less read", async () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, r6 = (v) => +v.toFixed(6);
  // (Wavy, so that simplifying leaves them huge.)
  const ring = (x, y, r, n) => { const l = Array.from({ length: n }, (_, i) => { const t = i / n * 2 * Math.PI, k = r * (1 + 0.1 * Math.sin(41 * t) + 0.02 * Math.sin(977 * t)); return [r6(x + 1.4 * k * Math.cos(t)), r6(y + k * Math.sin(t))]; }); return [...l, l[0]]; };
  const boxOf = (g) => { const p = g.coordinates.flat(g.type === "MultiPolygon" ? 2 : g.type === "LineString" ? 0 : 1); return [0, 1].map((k) => Math.min(...p.map((c) => c[k]))).concat([0, 1].map((k) => Math.max(...p.map((c) => c[k])))); };
  const rec = (t, id, tags, g) => { const b = boxOf(g); return { t, id, tags, p: [r6((b[0] + b[2]) / 2), r6((b[1] + b[3]) / 2)], b, g }; };
  const lake = { type: "Polygon", coordinates: [ring(-80.9, 43.6, 0.25, 16000), ring(-80.95, 43.6, 0.08, 6000), ring(-80.75, 43.65, 0.01, 12)] };
  const isles = { type: "MultiPolygon", coordinates: [[ring(-80.95, 43.6, 0.05, 9000)], [ring(-80.45, 43.8, 0.1, 9000)], ...Array.from({ length: 60 }, (_, i) => [ring(-81.2 + 0.015 * i, 43.2 + 0.03 * Math.sin(i), 0.004, 60)])] };
  const river = { type: "LineString", coordinates: Array.from({ length: 15000 }, (_, i) => [r6(-81.4 + i * 8e-5), r6(43.4 + 0.1 * Math.sin(i / 700) + 0.004 * Math.sin(i / 9))]) };
  const b = await served([{ tip: 1, zoom: 8, bbox: [-81.5625, 43.06889, -80.15625, 44.08758], records: [
    rec("r", 1, { natural: "water", name: "Lake" }, lake), rec("r", 2, { natural: "wood", name: "Isles" }, isles), rec("w", 3, { waterway: "river", name: "River" }, river), { t: "n", id: 4, tags: { amenity: "cafe" }, p: [-80.4, 43.4] }] }]);
  try {
    const wasm = new WebAssembly.Module(readFileSync(new URL("../js/sqlwasm/furfle_sql.wasm", import.meta.url)));
    let bytes = 0;
    const engine = () => openEngine(wasm, (wants) => wants.map(([file, at, n]) => { const all = readFileSync(join(b.dir, file)), got = n === null ? all : all.subarray(at, at + n); bytes += got.length; return got; }));
    const whole = engine(), runs = engine();
    const at = () => [r6(-81.5 + 1.3 * rnd()), r6(43.1 + 0.9 * rnd())];
    const round = () => { const [x, y] = at(); return ring(x, y, 0.002 + 0.15 * rnd() ** 2, 9); };
    const places = [
      () => ({ type: "Point", coordinates: at() }),
      () => ({ type: "Polygon", coordinates: [round()] }),
      () => { const [x, y] = at(); return { type: "Polygon", coordinates: [ring(x, y, 0.4, 20), ring(x, y, 0.38, 20)] }; },
      () => ({ type: "MultiPolygon", coordinates: [[round()], [round()]] }),
      () => ({ type: "LineString", coordinates: [at(), at()] }),
      () => ({ type: "MultiPoint", coordinates: [at(), at()] }),
      // (All in the lake's hole, or in the lake with the hole in it.)
      () => ({ type: "Point", coordinates: [-80.95, 43.6 + 0.12 * rnd()] }),
      () => ({ type: "Polygon", coordinates: [ring(-80.95, 43.6, 0.06 + 0.06 * rnd(), 30)] }),
    ];
    const seen = new Set();
    for (let i = 0; i < 400; i++) {
      const g = `'${JSON.stringify(places[i % places.length]())}'`, place = i % 3 ? g : `around(${g}, ${Math.round(5 + 3000 * rnd() ** 2)})`;
      // (By all of each: the shapes read, and asked.)
      const want = whole.query(`select osm, intersects(shape, ${place}) from pois where osm in ('r1', 'r2', 'w3')`).rows.filter((r) => r[1]).map((r) => r[0]).sort();
      const q = `from pois where name is not null and intersects(shape, ${place})`;
      assert.deepEqual(runs.query(`select osm ${q}`).rows.map((r) => r[0]).sort(), want, place);
      assert.equal(+runs.query(`select count(*) ${q}`).rows[0][0], want.length, place);
      seen.add(want.join());
    }
    assert.ok(seen.size >= 6, [...seen].join(" | "));
    // Of a point by one, a small part of it is read; its rows' shapes whole, when asked for.
    const one = engine();
    one.query(`select osm from pois where intersects(shape, '{"type":"Point","coordinates":[-80.9,43.6]}')`);
    const some = one.shapes(), alone = engine();
    alone.query("select shape from pois where osm = 'r1'");
    assert.ok(some.used.bytes + some.missed.bytes < alone.shapes().used.bytes / 4, JSON.stringify([some, alone.shapes()]));
  } finally { b.close(); }
});

// The page's reader (js/sqlwasm/reads.js), as its worker, asked as db.js asks: read(wants) is
// "read", or the error it says. (The worker's stand-ins stay: it looks for its reads' timings a
// second on.)
async function reader(fetch) {
  const port = {}, data = new SharedArrayBuffer(1024), c = new Int32Array(new SharedArrayBuffer(16));
  Object.assign(globalThis, { self: { location: { href: "https://example.com/" } }, postMessage: () => {}, fetch });
  globalThis.onmessage ??= null;
  await import("../js/sqlwasm/reads.js");
  const tell = (m) => globalThis.onmessage({ data: m });
  await tell({ port, goblin: "https://example.com/b", base: null, data, ctrl: c.buffer, lazy: true });
  const ask = async (q) => { await port.onmessage({ data: q }); return c[3] ? new TextDecoder().decode(new Uint8Array(data).slice(0, c[1])) : "read"; };
  const any = async (...batches) => { const said = await ask({ any: batches.map(([n, wants]) => [n, wants.map(([at, n]) => ["x.bin", at, n])]) }), v = new DataView(data); return said === "read" ? { n: v.getUint32(0, true), of: v.getUint32(4, true) } : said; };
  return { any, begin: (budget) => ask({ begin: true, budget }), read: (...wants) => ask({ wants: wants.map(([at, n]) => ["x.bin", at, n]) }), stop: () => tell({ stop: true }) };
}
const ranged = ({ headers }) => { const [a, b] = headers.Range.slice(6).split("-").map(Number), n = b - a + 1; return new Response(new Uint8Array(n), { status: 206, headers: { "content-length": n } }); };

test("reads after one over budget say so too, not that they're stopped; those after a stop, stopped", async () => {
  const was = globalThis.fetch;
  try {
    const r = await reader(async (_, init) => ranged(init));
    await r.begin(1000);
    assert.equal(await r.read([0, 600]), "read");
    const over = await r.read([100000, 600]);
    assert.match(over, /^over budget: this query needs at least/);
    assert.equal(await r.read([200000, 10]), over);
    // The next query: its own budget.
    await r.begin(1000);
    assert.equal(await r.read([300000, 600]), "read");
    r.stop();
    assert.equal(await r.read([400000, 10]), "stopped");
    assert.equal(await r.read([500000, 5000]), "stopped");
  } finally { globalThis.fetch = was; }
});

test("of batches begun, the first that's done is given first, and each once; none of the query before", async () => {
  const was = globalThis.fetch;
  try {
    const slow = [];
    const r = await reader((_, init) => (init.headers.Range.startsWith("bytes=1000000-") ? new Promise((go) => slow.push(() => go(ranged(init)))) : Promise.resolve(ranged(init))));
    await r.begin();
    assert.deepEqual(await r.any([1, [[1000000, 10]]], [2, [[0, 10], [500000, 20]]]), { n: 2, of: 2 });
    assert.deepEqual(await r.any([3, [[2000000, 5]]]), { n: 3, of: 1 });
    slow.pop()();
    assert.deepEqual(await r.any(), { n: 1, of: 1 });
    // (One fails: so it's said, and of those after.)
    await r.begin(100);
    assert.match(await r.any([4, [[3000000, 5000]]]), /^over budget/);
    assert.match(await r.any([5, [[0, 10]]]), /^over budget/);
    await r.begin();
    assert.deepEqual(await r.any([6, [[0, 10]]]), { n: 6, of: 1 });
  } finally { globalThis.fetch = was; }
});

test("at most 32 requests at once, however many a query asks for; stopped, those waiting aren't made", async () => {
  const was = globalThis.fetch;
  try {
    let live = 0, most = 0, made = 0;
    const r = await reader(async (_, init) => {
      made++; most = Math.max(most, ++live);
      await new Promise((ok) => setTimeout(ok, 2));
      live--;
      init.signal.throwIfAborted();
      return ranged(init);
    });
    // (Too far apart to be read as one.)
    const far = (from) => Array.from({ length: 300 }, (_, i) => [from + i * 100000, 10]);
    await r.begin();
    assert.equal(await r.read(...far(1e9)), "read");
    assert.deepEqual([made, most, live], [300, 32, 0]);
    made = 0;
    const got = r.read(...far(2e9));
    r.stop();
    assert.equal(await got, "stopped");
    await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual([made <= 32, live], [true, 0]);
    // The next query's: as many at once as ever.
    made = most = 0;
    await r.begin();
    assert.equal(await r.read(...far(3e9)), "read");
    assert.deepEqual([made, most], [300, 32]);
  } finally { globalThis.fetch = was; }
});

test("a request that stalls is made again, once; stalled again, the query fails saying so", async () => {
  const was = globalThis.fetch;
  try {
    // (Never answers, till it's given up on.)
    const hang = (init) => new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason)));
    // (Its start, then nothing more of its body.)
    const half = (init) => { const n = Number(init.headers.Range.slice(6).split("-")[1]) + 1; return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1)); }, cancel() {} }), { status: 206, headers: { "content-length": n } }); };
    let made = 0, stall = 0;
    const r = await reader(async (_, init) => { made++; if (stall-- > 0) return made % 2 ? hang(init) : half(init); return ranged(init); });
    (await import("../js/sqlwasm/reads.js")).stallAfter(50);
    await r.begin();
    // (A stall before it answers, then an answer; and again; and two stalls.)
    for (const [k, first, want] of [[1, 1, "read"], [2, 1, "read"], [3, 2, /^x\.bin: no answer from the server for 0\.05 s, twice: run the query again$/]]) {
      made = 0; stall = first;
      await r.begin();
      const got = await r.read([k * 1e7, 10]);
      if (typeof want === "string") assert.equal(got, want); else assert.match(got, want);
      assert.equal(made, 2);
    }
    // (A stall mid-body, then an answer.)
    made = 1; stall = 1;
    await r.begin();
    assert.equal(await r.read([5e8, 10]), "read");
    // Stopped while it waits: stopped, not made again.
    made = 0; stall = 5;
    await r.begin();
    const got = r.read([6e8, 10]);
    await new Promise((ok) => setTimeout(ok, 10));
    r.stop();
    assert.equal(await got, "stopped");
    assert.equal(made, 1);
  } finally { globalThis.fetch = was; }
});
