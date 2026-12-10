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

test("normalize", () => {
  assert.equal(normalize("St. Albert"), "stalbert");
  assert.equal(normalize("Saint-Jean-sur-Richelieu"), "saintjeansurrichelieu");
  assert.equal(normalize("Zürich"), "zurich");
  assert.equal(normalize("São Paulo"), "saopaulo");
  assert.equal(normalize("İstanbul"), "istanbul");
  assert.equal(normalize("ＴＯＫＹＯ"), "tokyo");
  assert.equal(normalize("東京都"), "東京都");
  assert.equal(normalize(null), "");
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
  // Many rows under "jasper", so it has a block of its own.
  const list = [["Jasper", 100]];
  for (let i = 0; i < 400; i++) list.push([`Jasper ${String(i).padStart(3, "0")} Lake`, i]);
  const file = build(rows(list), { blockBytes: 256, keep: 3 });
  const index = await open("x", server(file));
  assert.ok(index.info.blocks > 1);
  const { records } = await index.lookup("jasper alberta");
  assert.deepEqual(records.map((r) => r.text), ["Jasper"]);
});

test("matches a brute-force search on a tree split many times", async () => {
  const rand = random(7);
  const letters = "abcé日";
  const list = [];
  for (let i = 0; i < 6000; i++) {
    let key = "";
    for (let n = 1 + Math.floor(rand() * 8); n > 0; n--) key += letters[Math.floor(rand() * letters.length)];
    list.push([key, Math.floor(rand() * 1000), `${key}#${i}`]);
  }
  const keep = 5;
  const file = build(rows(list), { blockBytes: 300, keep });
  const index = await open("x", server(file));
  assert.ok(index.info.depth >= 3, `depth ${index.info.depth}`);
  const all = list.map(([key, score, data]) => ({ key: normalize(key), score, data }));
  const rank = (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  for (let i = 0; i < 300; i++) {
    let q = "";
    for (let n = Math.floor(rand() * 6); n > 0; n--) q += letters[Math.floor(rand() * letters.length)];
    const { records, complete } = await index.lookup(q);
    q = normalize(q);
    const got = records.map((r) => r.text);
    const under = all.filter((r) => r.key.startsWith(q)).sort(rank);
    const over = all.filter((r) => q.startsWith(r.key) && r.key !== q);
    if (complete) {
      assert.deepEqual(new Set(got), new Set([...under, ...over].map((r) => r.data)), q);
    } else {
      for (const r of over) assert.ok(got.includes(r.data), `${q}: missing ${r.data}`);
      // Ties at the cut-off may go either way; scores must not.
      const best = under.slice(0, keep).map((r) => r.score);
      const gotUnder = records.filter((r) => r.key.startsWith(q)).map((r) => r.score);
      assert.deepEqual(gotUnder.slice(0, keep), best, q);
    }
    for (let k = 1; k < records.length; k++) assert.ok(records[k - 1].score >= records[k].score);
  }
});

test("reads only the blocks a query walks through, once", async () => {
  const rand = random(3);
  const list = [];
  for (let i = 0; i < 20000; i++) list.push([`k${Math.floor(rand() * 1e9).toString(36)}`, i % 97]);
  const file = build(rows(list), { blockBytes: 2048 });
  const { fetch, log } = server(file);
  const index = await open("x", { fetch, initialBytes: 4096 });
  const before = log.length;
  await index.lookup("k1a2");
  const walked = log.length - before;
  assert.ok(walked >= 1 && walked <= 4, `${walked} requests`);
  await index.lookup("k1a2");
  await index.lookup("k1a");
  assert.equal(log.length, before + walked);
});

test("works with a server that ignores Range", async () => {
  const list = [];
  for (let i = 0; i < 3000; i++) list.push([`place ${i}`, i]);
  const file = build(rows(list), { blockBytes: 512 });
  const { fetch, log } = server(file, { ranges: false });
  const index = await open("x", { fetch });
  const { records } = await index.lookup("place 299");
  assert.deepEqual(records.slice(0, 2).map((r) => r.text), ["place 2999", "place 2998"]);
  assert.equal(log.length, 1);
});

test("a file smaller than the first read", async () => {
  const index = await open("x", server(build(rows([["a", 1]]))));
  assert.equal((await index.lookup("a")).records[0].text, "a");
});

test("keys beyond the BMP, and empty keys", async () => {
  const file = build(rows([["𠀋𠀋", 2], ["𠀋a", 1], ["!!!", 5, "empty"]]));
  const index = await open("x", server(file));
  assert.deepEqual((await index.lookup("𠀋")).records.map((r) => r.text), ["empty", "𠀋𠀋", "𠀋a"]);
});

test("stores meta", async () => {
  const index = await open("x", server(build(rows([["a", 1]]), { meta: { built: "today" } })));
  assert.deepEqual(index.meta, { built: "today" });
  assert.equal(index.info.records, 1);
});

test("the same rows build the same bytes", () => {
  const list = rows([["b", 1], ["a", 1], ["ab", 3], ["a", 1, "other"]]);
  assert.deepEqual(build(list), build([...list].reverse().reverse()));
});

test("rejects what is not an index", async () => {
  await assert.rejects(open("x", server(new TextEncoder().encode("<html>not found</html>"))), /not an index file/);
  assert.throws(() => build(rows([["a", -1]])), /score/);
  assert.throws(() => build(rows([["a", 1.5]])), /score/);
});

test("a long prefix many keys share is one step, not one per character", async () => {
  const rand = random(11);
  const list = [];
  for (let i = 0; i < 3000; i++) list.push([`сельское поселение ${Math.floor(rand() * 1e9).toString(36)}`, i]);
  const file = build(rows(list), { blockBytes: 1024, keep: 10 });
  const { fetch, log } = server(file);
  const index = await open("x", { fetch, initialBytes: 64 });
  const before = log.length;
  const { records } = await index.lookup(list[1234][0]);
  assert.deepEqual(records.map((r) => r.text), [list[1234][0]]);
  assert.ok(log.length - before <= 4, `${log.length - before} requests`);
  assert.ok(index.info.depth <= 4, `depth ${index.info.depth}`);
});

test("matches a brute-force search when keys share long stretches", async () => {
  const rand = random(5);
  const stems = ["saintjean", "saintjacques", "sankt", "san", "santa", "𠀋𠀌𠀋", "𠀋𠀍"];
  const list = [];
  for (let i = 0; i < 4000; i++) {
    let key = stems[Math.floor(rand() * stems.length)];
    for (let n = Math.floor(rand() * 4); n > 0; n--) key += "abc"[Math.floor(rand() * 3)];
    if (rand() < 0.3) key += stems[Math.floor(rand() * stems.length)];
    list.push([key, Math.floor(rand() * 1000), `${key}#${i}`]);
  }
  const file = build(rows(list), { blockBytes: 400, keep: 4 });
  const index = await open("x", { ...server(file), initialBytes: 64 });
  const all = list.map(([key, score, data]) => ({ key, score, data }));
  const queries = new Set([""]);
  for (const { key } of all) for (let n = 1; n <= key.length; n++) queries.add(key.slice(0, n));
  for (const q of [...queries].slice(0, 200)) queries.add(q + "z").add(q + "𠀍");
  const rank = (a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  for (const raw of queries) {
    const q = normalize(raw);
    if (q !== raw) continue; // a cut surrogate pair
    const { records, complete } = await index.lookup(q);
    const got = records.map((r) => r.text);
    const under = all.filter((r) => r.key.startsWith(q)).sort(rank);
    const over = all.filter((r) => q.startsWith(r.key) && r.key !== q);
    for (const r of over) assert.ok(got.includes(r.data), `${q}: missing ${r.data}`);
    if (complete) assert.equal(got.length, under.length + over.length, q);
    else assert.deepEqual(records.filter((r) => r.key.startsWith(q)).map((r) => r.score).slice(0, 4), under.slice(0, 4).map((r) => r.score), q);
  }
});

test("a block's busiest children come first, so the first read covers them", async () => {
  const list = [["apple", 1], ["aardvark", 1]];
  for (let i = 0; i < 50; i++) list.push([`zebra ${i}`, i]);
  const index = await open("x", server(build(rows(list), { blockBytes: 128, keep: 2 })));
  const [first, second] = [...index.root.children.values()];
  assert.equal(first.label, "zebra");
  assert.ok(first.offset < second.offset);
});

test("calls fetch as a plain function, as a browser's fetch needs", async () => {
  const { fetch } = server(build(rows([["a", 1]])));
  const strict = function (...args) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    return fetch(...args);
  };
  const index = await open("x", { fetch: strict, initialBytes: 8 });
  assert.equal((await index.lookup("a")).records[0].text, "a");
});

// A server whose responses arrive a tick later, counting rounds: requests
// sent together, before any of them answered, are one round trip.
function slowServer(bytes) {
  const { fetch } = server(bytes);
  const log = { rounds: 0, requests: 0 };
  let answered = 0, lastRoundAt = -1;
  const slow = async (url, init) => {
    log.requests++;
    if (answered !== lastRoundAt || log.rounds === 0) { log.rounds++; lastRoundAt = answered; }
    await new Promise((r) => setTimeout(r, 1));
    answered++;
    return fetch(url, init);
  };
  return { fetch: slow, log };
}

test("a long query from cold takes two round trips at most, however deep", async () => {
  const rand = random(13);
  const list = [];
  for (let i = 0; i < 20000; i++) list.push([`k${Math.floor(rand() * 1e12).toString(36)}`, i % 97]);
  const file = build(rows(list), { blockBytes: 512, keep: 3 });
  for (const q of [list[5][0], list[777][0].slice(0, 5), list[42][0] + "zz"]) {
    const { fetch, log } = slowServer(file);
    const index = await open("x", { fetch, initialBytes: 1 << 16 });
    assert.ok(index.info.depth >= 4, `depth ${index.info.depth}`);
    log.rounds = 0;
    const got = await index.lookup(q);
    assert.ok(log.rounds <= 2, `${q}: ${log.rounds} round trips`);
    // The same answer as walking block by block.
    const walk = await open("x", server(file));
    walk.dir = null;
    assert.deepEqual(got.records.map((r) => r.text), (await walk.lookup(q)).records.map((r) => r.text), q);
  }
});

test("rows keyed exactly by a skipped block's prefix still come back", async () => {
  const list = [["Pa", 500, "Pa"], ["Paris", 400, "Paris"]];
  for (let i = 0; i < 400; i++) list.push([`Paris ${String(i).padStart(3, "0")}`, i]);
  const index = await open("x", server(build(rows(list), { blockBytes: 128, keep: 2 })));
  assert.ok(index.dir.size > 2);
  const { records } = await index.lookup("paris 12");
  assert.deepEqual(records.slice(0, 2).map((r) => r.text), ["Pa", "Paris"]);
});

test("still reads format 2 files (no directory)", async () => {
  const v2 = Uint8Array.from(atob("UlRSSQIAAABaAAAAcgAAAAAAAAAnAAAAeyJub3JtYWxpemF0aW9uIjoibmZrZC1sb3dlci1ub21hcmtzLWFsbnVtLTEiLCJyZWNvcmRzIjo2MSwiYmxvY2tzIjo4LCJkZXB0aCI6MiwibWV0YSI6e319AAAAAAAAmWNky0osLkgtsmaCMlLYvMA0D4RrapmTmJ1qzexlagkAAAAAAAAA1GNjNPBhNAxhNAplNA5lNAljNA1kZkhh80osLkgtYjO1zEnMTrVm9jK1ZDO1ALGtmL1MLQABAAAAAAAAFca5EYAwAAOwYDDfNEmAPCt4Cwoq2L/mrEphZ//u99mgzuatUGP1FqiyeDNUeHmELp7eBJ08vBE6mD1AmckboMToBSj+AQAAAAAAABXGtw3DQAADQAEEG+WwiPjKK3ALFa7s/WuDV11V8/m9388C6+GdzrBuXukE6+KZjrBOHukA6+Ce9rB2bmkHa2NJW1iFShtY4prWsNY/AQAAAAAAABXGuQ2DAAADwEiWG2oI/w5g/hW8BQVVsn+NfNV9Cl7/+/eMsC6e6QDr5JH2sA7uaQdr55a2sDauaQNr5ZLWsBYq/cIS57SCNXNKS1jTCwEAAAAAAAAVxrkNgwAAA0Akyw1D8ENawLwreIsUqWD/OvJVV5S83+/z+8C6eaUTrItnOsI6eaQDrIN72sPauaUdrI1KW1jimjawVi5pDWvhnFaw5j8BAAAAAAAAFcYxDoMwAANAJMtLX9JCgQRMAl/wLzowtf+fK990w4PX7/O9K6yLZ1pgnezpCquzpQusxiOdYR1U+oYl7ukEa+eWjrA21vQFq7KkT1jlDwEAAAAAAAAVxrsNhTAAA0Akyw3TQBLnAxt4i1e8Cvavka+6bed6f8//hrU40wvW5EgXrMGeTlidSgcssaUdVmNNBauypA1W4ZlWWCePtMA6Pg=="), (c) => c.charCodeAt(0));
  const index = await open("x", server(v2));
  assert.equal(index.dir, undefined);
  assert.deepEqual((await index.lookup("jasper 1")).records.map((r) => r.text), ["Jasper", "J19", "J18", "J17", "J16", "J15", "J14", "J13", "J12", "J11", "J10"]);
  assert.deepEqual((await index.lookup("jasper alberta")).records.map((r) => r.text), ["Jasper"]);
});
