// SPDX-License-Identifier: AGPL-3.0-only
// The live data kept on disk between runs (#1049, tools/sql/cache.mjs): never another
// answer than the server's, only sooner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cachedFetch } from "../tools/sql/cache.mjs";

const SITE = "https://h/site";
const body = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7 + (i >> 8)) % 251);
// A server of files (path -> bytes or { bytes, etag }); asked: what it's asked for.
function served(files) {
  const asked = [];
  const fetch = async (url, init) => {
    const u = new URL(url), path = u.href.slice(SITE.length + 1).split("?")[0], h = new Headers(init?.headers), range = h.get("range");
    asked.push(`${path}${range ? ` ${range.slice(6)}` : ""}${h.get("if-none-match") ? ` ${h.get("if-none-match")}` : ""}`);
    const f = files[path], all = f?.bytes ?? f;
    if (!all) return new Response("no", { status: 404 });
    if (f.etag && h.get("if-none-match") === f.etag) return new Response(null, { status: 304 });
    const m = /(\d+)-(\d+)/.exec(range || ""), part = m ? all.subarray(+m[1], +m[2] + 1) : all;
    return new Response(part, { status: m ? 206 : 200, headers: { "content-length": String(part.length), ...(f.etag && { etag: f.etag }), ...(m && { "content-range": `bytes ${m[1]}-${+m[1] + part.length - 1}/${all.length}` }) } });
  };
  return { fetch, asked };
}
const get = async (f, path, a, b) => { const r = await f(`${SITE}/${path}?r=1`, a == null ? undefined : { headers: { Range: `bytes=${a}-${b}` } }); return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()), kept: r.headers.get("x-kept") === "1" }; };
const inTemp = (f) => async () => { const dir = mkdtempSync(join(tmpdir(), "sqlcache-")); try { await f(join(dir, "c/sql.db")); } finally { rmSync(dir, { recursive: true, force: true }); } };
const open = (s, file, more = {}) => cachedFetch(s.fetch, { file, site: SITE, limit: 1e6, ...more });
const P = "goblin/b1/tiles.0.pack";

test("sql cache: any range of what's kept, by one or several; else asked for", inTemp(async (file) => {
  const s = served({ [P]: body });
  let f = open(s, file);
  for (const [a, b] of [[100, 199], [200, 299], [250, 399], [4900, 5999]]) assert.deepEqual(await get(f, P, a, b), { status: 206, bytes: body.slice(a, b + 1), kept: false });
  f = open(s, file); // (another run)
  s.asked.length = 0;
  for (const [a, b] of [[100, 199], [150, 160], [120, 399], [205, 260], [4950, 4999], [4950, 9999]]) {
    assert.equal(f.kept(`${SITE}/${P}`, { headers: { Range: `bytes=${a}-${b}` } }), true);
    assert.deepEqual(await get(f, P, a, b), { status: 206, bytes: body.slice(a, b + 1), kept: true }, `${a}-${b}`);
  }
  assert.deepEqual(s.asked, []);
  for (const [a, b] of [[99, 199], [100, 400], [4899, 4999]]) {
    assert.equal(f.kept(`${SITE}/${P}`, { headers: { Range: `bytes=${a}-${b}` } }), false);
    assert.deepEqual(await get(f, P, a, b), { status: 206, bytes: body.slice(a, b + 1), kept: false }, `${a}-${b}`);
  }
  // (Past the file's end: not kept.)
  assert.equal(f.kept(`${SITE}/${P}`, { headers: { Range: "bytes=6000-6010" } }), false);
  // (A 404.)
  s.asked.length = 0;
  assert.equal((await get(f, "goblin/b1/nothere")).status, 404);
  assert.equal((await get(f, "goblin/b1/nothere")).status, 404);
  assert.equal(s.asked.length, 2, "a 404 isn't kept");
}));

test("sql cache: a whole file; not one with no hash or build in its name, nor another server's", inTemp(async (file) => {
  const s = served({ "goblin/b1/index.json": body, "transit/x.json": body, "places/places-0123456789ab.bin": body, "places/other.bin": body });
  const f = open(s, file);
  for (const [path, kept] of [["goblin/b1/index.json", true], ["places/places-0123456789ab.bin", true], ["places/other.bin", false], ["transit/x.json", false]]) {
    await get(f, path);
    assert.deepEqual(await get(f, path), { status: 200, bytes: body, kept }, path);
  }
  assert.deepEqual((await get(f, "goblin/b1/index.json", 10, 19)).bytes, body.slice(10, 20));
  s.asked.length = 0;
  assert.equal(f.kept("https://other/site/goblin/b1/index.json", { headers: { Range: "bytes=0-9" } }), false);
}));

test("sql cache: a body cut short, not the range asked for, or stopped: not kept", inTemp(async (file) => {
  const answers = [
    () => new Response(body.subarray(0, 50), { status: 206, headers: { "content-range": "bytes 0-99/5000" } }),
    () => new Response(body.subarray(0, 100), { status: 206, headers: { "content-range": "bytes 1-100/5000" } }),
    () => new Response(body, { status: 200 }),
    () => new Response(body.subarray(0, 100), { status: 206 }),
    () => new Response(new ReadableStream({ start(c) { c.enqueue(body.subarray(0, 60)); c.error(new Error("dropped")); } }), { status: 206, headers: { "content-range": "bytes 0-99/5000" } }),
  ];
  let i = 0;
  const f = cachedFetch(async () => answers[i++](), { file, site: SITE, limit: 1e6 });
  for (const _ of answers) {
    await get(f, P, 0, 99).catch((e) => assert.match(e.message, /dropped/));
    assert.equal(f.kept(`${SITE}/${P}`, { headers: { Range: "bytes=0-99" } }), false);
  }
}));

test("sql cache: the pointers asked for by their ETag; what they no longer name, deleted", inTemp(async (file) => {
  const text = (s) => new TextEncoder().encode(s), [a, b] = ["places/places-aaaaaaaaaaaa.bin", "places/places-bbbbbbbbbbbb.bin"], L = "places/latest.json";
  const files = { [a]: body, [b]: body, [L]: { bytes: text(`{"url":"${SITE}/${a}"}`), etag: '"1"' } };
  const s = served(files);
  let f = open(s, file);
  await get(f, L); await get(f, a); await get(f, "goblin/b1/x");
  // (Asked for less than an hour ago: not again. Then by its ETag, which counts as asked.)
  const hourAgo = () => { const db = new DatabaseSync(file); db.exec("update files set checked = checked - 3700 where checked is not null"); db.close(); };
  s.asked.length = 0;
  f = open(s, file);
  for (let i = 0; i < 2; i++) assert.deepEqual(await get(f, L), { status: 200, bytes: files[L].bytes, kept: true });
  assert.deepEqual(s.asked, []);
  hourAgo();
  for (let i = 0; i < 2; i++) { f = open(s, file); assert.deepEqual(await get(f, L), { status: 200, bytes: files[L].bytes, kept: true }); }
  assert.deepEqual(s.asked, [`${L} "1"`]);
  assert.equal((await get(f, a)).kept, true);
  files[L] = { bytes: text(`{"url":"${SITE}/${b}","more":1}`), etag: '"2"' };
  hourAgo();
  f = open(s, file);
  assert.deepEqual(await get(f, L), { status: 200, bytes: files[L].bytes, kept: false });
  await get(f, b);
  f = open(s, file);
  assert.deepEqual([(await get(f, L)).bytes, (await get(f, b)).kept], [files[L].bytes, true]);
  const db = new DatabaseSync(file);
  assert.deepEqual(db.prepare("select path from files order by path").all().map((r) => r.path), [L, b]);
  assert.equal(db.prepare("select count(*) as n from bytes").get().n, 2);
  db.close();
}));

test("sql cache: the boundary file's pieces kept, until the pointer names another build", inTemp(async (file) => {
  const V = "boundaries/boundaries-0123456789abcdef", W = "boundaries/boundaries-fedcba9876543210", B = "boundaries/boundaries.json";
  const said = (v, etag) => ({ bytes: new TextEncoder().encode(JSON.stringify({ fgb: `${v.slice(11)}.fgb`, pieces: [0] })), etag });
  const files = { [B]: said(V, '"1"'), [`${V}.0.bin`]: body, [`${V}.12.bin`]: body, [`${W}.0.bin`]: body };
  const s = served(files), f = open(s, file);
  for (const n of [0, 12]) { await get(f, `${V}.${n}.bin`, 10, 99); assert.equal((await get(f, `${V}.${n}.bin`, 10, 99)).kept, true); }
  await get(f, B); // (asked for the first time: the pieces are its build's)
  for (const n of [0, 12]) assert.equal((await get(f, `${V}.${n}.bin`, 10, 99)).kept, true);
  const db = new DatabaseSync(file);
  db.exec("update files set checked = checked - 4000 where path like '%.json'");
  db.close();
  files[B] = said(W, '"2"');
  const g = open(s, file);
  await get(g, B);
  for (const n of [0, 12]) assert.equal(g.kept(`${SITE}/${V}.${n}.bin`, { headers: { Range: "bytes=10-99" } }), false);
}));

test("sql cache: builds that aren't live deleted (b1, not b10); none when it isn't said", inTemp(async (file) => {
  const s = served({ [P]: body, "goblin/b10/x": body, "places/places-aaaaaaaaaaaa.bin": body });
  const f = open(s, file);
  for (const p of [P, "goblin/b10/x", "places/places-aaaaaaaaaaaa.bin"]) await get(f, p);
  const kept = (f) => [P, "goblin/b10/x", "places/places-aaaaaaaaaaaa.bin"].map((p) => f.kept(`${SITE}/${p}`, { headers: { Range: "bytes=0-9" } }));
  assert.deepEqual(kept(open(s, file)), [true, true, true]);
  assert.deepEqual(kept(open(s, file, { live: ["b10"] })), [false, true, true]);
  // (The run that had it open: what's gone is asked for again, not an error.)
  assert.deepEqual(await get(f, P, 0, 9), { status: 206, bytes: body.slice(0, 10), kept: false });
}));

test("sql cache: past the limit, the longest unused deleted first", inTemp(async (file) => {
  const s = served(Object.fromEntries("abcdef".split("").map((k) => [`goblin/b1/${k}`, body])));
  let f = open(s, file, { limit: 20000 });
  for (const k of "abcd") await get(f, `goblin/b1/${k}`);
  const db = new DatabaseSync(file);
  db.exec("update ranges set used = 1000 + id"); // (long ago, a first)
  f = open(s, file, { limit: 20000 });
  assert.equal((await get(f, "goblin/b1/a")).kept, true); // (used now)
  await get(f, "goblin/b1/e");
  const left = db.prepare("select path from files where id in (select file from ranges) order by path").all().map((r) => r.path.at(-1));
  assert.deepEqual(left, ["a", "d", "e"]);
  assert.ok(db.prepare("select sum(length(data)) as n from bytes").get().n <= 20000);
  assert.deepEqual(db.prepare("select id from ranges order by id").all(), db.prepare("select id from bytes order by id").all());
  db.close();
}));

test("sql cache: a file that's no database made again; one that can't be made, done without", inTemp(async (file) => {
  const s = served({ [P]: body });
  mkdirSync(dirname(file));
  writeFileSync(file, "not a database, but long enough to be looked at as one".repeat(100));
  const f = open(s, file);
  assert.deepEqual(await get(f, P, 0, 9), { status: 206, bytes: body.slice(0, 10), kept: false });
  assert.equal((await get(f, P, 0, 9)).kept, true);
  const none = open(s, join(file, "no/such.db"));
  for (let i = 0; i < 2; i++) assert.deepEqual(await get(none, P, 0, 9), { status: 206, bytes: body.slice(0, 10), kept: false });
}));

test("sql cache: several runs at once, reading and deleting: each has the server's bytes", inTemp(async (file) => {
  const run = (n) => new Promise((done, no) => {
    const w = new Worker(`
      const { workerData: { url, file, n } } = require("node:worker_threads");
      import(url).then(async ({ cachedFetch }) => {
        const at = (i) => (i * 7 + (i >> 8)) % 251;
        const f = cachedFetch(async (u, { headers: { Range } }) => {
          const [a, b] = Range.slice(6).split("-").map(Number);
          return new Response(Uint8Array.from({ length: b - a + 1 }, (_, i) => at(a + i)), { status: 206, headers: { "content-range": "bytes " + a + "-" + b + "/100000" } });
        }, { file, site: "${SITE}", limit: 60000, live: n % 2 ? ["b1"] : ["b1", "b2"] });
        for (let k = 0; k < 300; k++) {
          const a = ((k * 37 + n * 11) % 90) * 1000, len = 500 + ((k * 13) % 7) * 400;
          const got = new Uint8Array(await (await f("${SITE}/goblin/b" + (1 + (k % 2)) + "/x", { headers: { Range: "bytes=" + a + "-" + (a + len - 1) } })).arrayBuffer());
          if (got.length !== len || got.some((v, i) => v !== at(a + i))) throw new Error("wrong bytes");
        }
      });`, { eval: true, workerData: { url: new URL("../tools/sql/cache.mjs", import.meta.url).href, file, n } });
    w.on("error", no); w.on("exit", (c) => (c ? no(new Error(`exit ${c}`)) : done()));
  });
  await Promise.all([0, 1, 2, 3].map(run));
  const db = new DatabaseSync(file);
  assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
  assert.deepEqual(db.prepare("select id from ranges order by id").all(), db.prepare("select id from bytes order by id").all());
  assert.ok(db.prepare("select count(*) as n from ranges").get().n > 0);
  db.close();
}));
