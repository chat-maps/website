import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "../src/build.js";
import { open, normalize } from "../src/index.js";

// A server for bytes that honours Range (or not), logging each request.
function server(bytes, { ranges = true } = {}) {
  const log = [];
  const fetch = async (url, init) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range ?? "");
    log.push(m ? [+m[1], +m[2]] : "all");
    if (!ranges || !m) return new Response(bytes);
    const a = +m[1];
    const b = Math.min(+m[2], bytes.length - 1);
    return new Response(bytes.slice(a, b + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${bytes.length}` } });
  };
  return { fetch, log };
}

// A seeded generator, so a failure can be rerun.
function random(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

const rows = (list) => list.map(([key, score, data = key]) => ({ key, score, data }));
const order = (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

test("normalize", () => {
  assert.equal(normalize("St. Albert"), "stalbert");
  assert.equal(normalize("Zürich"), "zurich");
  assert.equal(normalize("東京都"), "東京都");
});

test("finds rows by a prefix of their key, best first", async () => {
  const file = build(rows([["Waterloo", 50], ["Waterloo", 20, "Waterloo, Iowa"], ["Waterford", 30], ["Kitchener", 40]]));
  const index = await open("x", server(file));
  const { records, complete } = await index.lookup("Water");
  assert.deepEqual(records.map((r) => r.text), ["Waterloo", "Waterford", "Waterloo, Iowa"]);
  assert.equal(complete, true);
  assert.deepEqual((await index.lookup("kitch")).records.map((r) => [r.key, r.score]), [["kitchener", 40]]);
  assert.deepEqual((await index.lookup("toronto")).records, []);
});

test("a query that runs past a key still finds it", async () => {
  const list = [["Jasper", 100], ["Ja", 1]];
  for (let i = 0; i < 400; i++) list.push([`Jasper ${String(i).padStart(3, "0")} Lake`, i]);
  const file = build(rows(list), { shardBytes: 256, summaryBytes: 1024, k: 3 });
  const { fetch, log } = server(file);
  const index = await open("x", { fetch, initialBytes: 16 });
  assert.ok(index.info.shards > 10);
  const before = log.length;
  assert.deepEqual((await index.lookup("jasper alberta")).records.map((r) => r.text), ["Jasper", "Ja"]);
  assert.equal(log.length - before, 0); // no key starts with the query; "Jasper" and "Ja" came with the contents
  const texts = (await index.lookup("jasper 01")).records.map((r) => r.text);
  assert.deepEqual([texts.length, texts[0], texts[1], texts.at(-1)], [12, "Jasper", "Jasper 019 Lake", "Ja"]);
  assert.equal(log.length - before, 1); // one shard
});

test("a big prefix reads its summary: the best rows, and those equal to it", async () => {
  const list = [["a", 0]];
  for (let i = 0; i < 2000; i++) list.push([`a${i}`, i]);
  const file = build(rows(list), { shardBytes: 512, summaryBytes: 2048, k: 5 });
  const { fetch, log } = server(file);
  const index = await open("x", { fetch, initialBytes: 16 });
  const before = log.length;
  const { records, complete } = await index.lookup("a");
  assert.equal(complete, false);
  assert.deepEqual(records.map((r) => r.key), ["a1999", "a1998", "a1997", "a1996", "a1995", "a"]);
  assert.equal(log.length - before, 1); // the summary; the row "a" itself came with the contents
  // Exact rows too many to sit by the contents get shards of their own, read alongside.
  const apart = await open("x", server(build(rows(list), { shardBytes: 512, summaryBytes: 2048, k: 5, exactBytes: 0 })));
  assert.deepEqual((await apart.lookup("a")).records.map((r) => r.key), ["a1999", "a1998", "a1997", "a1996", "a1995", "a"]);
  assert.ok(apart.exact.has("a"));
  // The same best rows under "a" and "a1": one summary, not two.
  assert.ok(index.summary.has("a1"));
  assert.equal(index.summary.get("a").offset, index.summary.get("a1").offset);
});

test("matches a brute-force search", async () => {
  const rand = random(7);
  const letters = "abcé ";
  const list = [];
  for (let i = 0; i < 3000; i++) {
    let key = "";
    for (let n = 1 + Math.floor(rand() * 7); n > 0; n--) key += letters[Math.floor(rand() * letters.length)];
    list.push([key, Math.floor(rand() * 1000), `${key}#${i}`]);
  }
  list.push(["😀a", 5], ["😀b", 6]);
  for (const opts of [{}, { shardBytes: 300, summaryBytes: 900, k: 20 }, { shardBytes: 300, summaryBytes: 900, k: 20, exactBytes: 0 }, { shardBytes: 100, summaryBytes: 1e9 }]) {
    const file = build(rows(list), opts);
    for (const ranges of [true, false]) {
      const index = await open("x", server(file, { ranges }));
      // Keys with no letters or digits aren't kept.
      const all = list.map(([key, score, data = key]) => ({ key: normalize(key), score, data })).filter((r) => r.key);
      for (const q of ["", "a", "ab", "abc", "ca", "éé", "b a", "cab", "aaaaaaaaaaa", "zz", "😀", "😀b", "acbacb"]) {
        const nq = normalize(q);
        const { records, complete } = await index.lookup(q);
        const want = all.filter((r) => r.key.startsWith(nq) || nq.startsWith(r.key)).sort(order);
        const got = records.map((r) => ({ key: r.key, score: r.score, data: r.text }));
        if (complete) {
          assert.deepEqual(got, want.map((r) => ({ key: r.key, score: r.score, data: r.data })), `${JSON.stringify(opts)} "${q}"`);
        } else {
          // The best k rows under the query, and every row the query runs past.
          const under = want.filter((r) => r.key.startsWith(nq) && r.key !== nq).slice(0, index.info.k);
          const past = want.filter((r) => !r.key.startsWith(nq) || r.key === nq);
          assert.deepEqual(got, [...under, ...past].sort(order).map((r) => ({ key: r.key, score: r.score, data: r.data })), `${JSON.stringify(opts)} "${q}" (summary)`);
        }
      }
    }
  }
});

test("keys worked out from the data aren't stored", async () => {
  const keyOf = (data) => data.split("\t")[0];
  const list = rows([["Paris", 9, "Paris\tFrance"], ["Paree", 3, "Paris\tFrance (slang)"]]);
  const plain = build(list);
  const lean = build(list, { keyOf });
  assert.ok(lean.length < plain.length);
  await assert.rejects(open("x", server(lean)), /built with keyOf/);
  const index = await open("x", { ...server(lean), keyOf });
  assert.deepEqual((await index.lookup("par")).records.map((r) => [r.key, r.text]), [["paris", "Paris\tFrance"], ["paree", "Paris\tFrance (slang)"]]);
  assert.throws(() => build(rows([["a", 1, "two\nlines"]])), /line break/);
});

test("a key with no letters or digits is left out: it would match every query", async () => {
  const index = await open("x", server(build(rows([["-", 5], ["Paris", 9]]))));
  assert.equal(index.info.dropped, 1);
  assert.deepEqual((await index.lookup("paris")).records.map((r) => r.text), ["Paris"]);
});

test("refuses a file that isn't one", async () => {
  await assert.rejects(open("x", server(new Uint8Array(100))), /not an index file/);
});
