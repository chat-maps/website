// The packs' dictionaries (#931, goblin-rs dicts.rs): made from samples, given to a build
// (DICTS), put beside its packs, and each piece read with the one its frame says: the same
// features as without; fetched once each, and only those needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { openGoblin } from "../js/goblin/index.js";
import { zstdFrames, dictionaryOf } from "../js/goblin/frames.js";
import { unpack } from "../js/goblin/unpack.js";
import { matchRules } from "../js/shared/rules.js";
import { unpackSync, dictsIn } from "../tools/goblin/unpack.mjs";
import { goblin } from "./goblin.helper.mjs";

let seed = 9;
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647), pick = (a) => a[Math.floor(rnd() * a.length)];
const box = [-81.5625, 43.06889, -80.15625, 44.08758];
const at = () => [box[0] + rnd() * 1.3, box[1] + rnd() * 0.95];
const cafe = (id) => ({ t: "n", id, tags: { amenity: "cafe", cuisine: pick(["coffee_shop", "bubble_tea", "sandwich"]), opening_hours: `Mo-Fr 0${Math.floor(rnd() * 9)}:00-17:00`, name: `Cafe ${id}` }, p: at() });
const road = (id) => { const [x, y] = at(); return { t: "w", id, tags: { highway: pick(["residential", "service"]), surface: "asphalt", name: `Road ${id}` }, g: { type: "LineString", coordinates: [[x, y], [x + 0.001, y + 0.001]] } }; };

// OUT, a build of the records, with DICTS or none, and what a query of it fetches.
function build(root, name, records, DICTS) {
  const src = join(root, "src"), out = join(root, name);
  mkdirSync(join(src, "tiles"), { recursive: true });
  writeFileSync(join(src, "tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
  writeFileSync(join(src, "index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 8, bbox: box, features: records.length }] }));
  for (const args of [["themed", src, out], ["kinds", src, out], ["columns", out, out]]) goblin(args, { env: { ...process.env, JOBS: "1", DICTS }, stdio: "ignore" });
  const asked = [];
  const fetch = async (url, opts) => {
    const file = url.slice("base/".length).split("?")[0];
    asked.push(file);
    let all;
    try { all = readFileSync(join(out, file)); } catch { return new Response("", { status: 404 }); }
    const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
    return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
  };
  return { out, asked, fetch, index: JSON.parse(readFileSync(join(out, "index.json"))) };
}

test("dictionaries: a build with them reads as one without, each fetched once, when needed", async () => {
  const root = mkdtempSync(join(tmpdir(), "dicts-"));
  try {
    // Samples as dictsample.mjs writes them, and dictionaries of poi, roads and the copy from them.
    mkdirSync(join(root, "samples"));
    for (const [name, one] of [["poi", cafe], ["roads", road], ["kinds", cafe]]) {
      const all = Array.from({ length: 1500 }, (_, i) => { const z = zstdCompressSync(JSON.stringify([one(1e6 + i), one(2e6 + i)])), h = Buffer.alloc(8); h.writeUInt32LE(i); h.writeUInt32LE(z.length, 4); return Buffer.concat([h, z]); });
      writeFileSync(join(root, "samples", `${name}.bin`), Buffer.concat(all));
    }
    const dicts = join(root, "dicts");
    goblin(["dicts", join(root, "samples"), dicts], { stdio: "ignore" });
    const ids = JSON.parse(readFileSync(join(dicts, "index.json"))).dictionaries;
    assert.deepEqual(Object.keys(ids).sort(), ["kinds", "poi", "roads"]);

    const records = [...Array.from({ length: 300 }, (_, i) => cafe(i + 1)), ...Array.from({ length: 300 }, (_, i) => road(i + 1))];
    const plain = build(root, "plain", records, ""), withd = build(root, "with", records, dicts);
    assert.equal(plain.index.dictionaries, undefined);
    assert.deepEqual(withd.index.dictionaries, ids);
    assert.deepEqual(readdirSync(join(withd.out, "dicts")).sort(), Object.values(ids).map((id) => `${id}.zdict`).sort());

    const read = async (b, rules) => (await (await openGoblin("base", { fetch: b.fetch })).query({ bbox: box, filter: matchRules(rules) })).features.sort((x, y) => (x.id < y.id ? -1 : 1));
    for (const rules of [[{ highway: "residential" }], [{ amenity: "cafe" }], [{ highway: "*" }]]) assert.deepEqual(await read(withd, rules), await read(plain, rules));
    const fetched = withd.asked.filter((f) => f.startsWith("dicts/"));
    assert.ok(fetched.includes(`dicts/${ids.roads}.zdict`));
    assert.equal(new Set(fetched).size, fetched.length, "each once");
    assert.ok(!plain.asked.some((f) => f.startsWith("dicts/")));

    // A piece of the pack: its frame says its dictionary; Node's reading too, and beside a frame with none.
    const t = withd.index.tiles[0], pack = readFileSync(join(withd.out, withd.index.pack || withd.index.parts[0].file));
    const poi = pack.subarray(t.offset + t.head + t.wayNames, t.offset + t.head + t.wayNames + (t.pieces?.[0] ?? t.chunks[0]));
    assert.equal(dictionaryOf(zstdFrames(poi)[0]), ids.poi);
    const both = Buffer.concat([zstdCompressSync("plain"), poi]), dict = dictsIn(withd.out);
    assert.equal(dictionaryOf(zstdFrames(both)[0]), 0);
    assert.deepEqual(Buffer.from(await unpack(new Uint8Array(both), dict)), unpackSync(both, dict));
    assert.throws(() => unpackSync(poi), /dictionary/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
