// SPDX-License-Identifier: AGPL-3.0-only
// has_tag(tags, 'vending~cheese') (#874): a part of a ;-list value, as the map's rules' ~
// (js/map/core/rules.js): vending=cheese, vending=milk;cheese and vending= eggs ; cheese, not
// vending=cheesecake. Anywhere, by the tag index's "vending~" (goblin-rs tagindex.rs
// LIST_KEYS): its blocks only, not every vending machine's; vending=cheese's own list as
// exact as before. A key that isn't a list key's: every value's blocks, the rows tested.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { openGoblin } from "../js/goblin/index.js";
import { goblin } from "./goblin.helper.mjs";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
globalThis.postMessage = () => {};
const { forTests } = await import("../js/sql/reader.js");
const { installTables } = await import("../js/sql/tables.js");

// 400 vending machines over a few degrees (many blocks), four with cheese among their
// values, one a cheesecake's; and shops with a ; in a key that isn't a list key's.
const records = [];
const at = (i) => [-81.8 + (i % 20) * 0.13, 42.2 + Math.floor(i / 20) * 0.13];
const cheesy = { 7: "cheese", 77: "milk;cheese", 177: " eggs ; cheese", 277: "cheese;milk;cheese", 377: "cheesecake" };
for (let i = 0; i < 400; i++) records.push({ t: "n", id: i + 1, tags: { amenity: "vending_machine", vending: cheesy[i] ?? (i % 3 ? "drinks" : "drinks;sweets") }, p: at(i) });
records.push({ t: "n", id: 900, tags: { shop: "deli", brand: "Milk;Cheese" }, p: at(3) });

test("has_tag vending~cheese anywhere: its parts' blocks, the parts matched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tagparts-"));
  try {
    mkdirSync(join(dir, "src/tiles"), { recursive: true });
    writeFileSync(join(dir, "src/tiles/1.json.gz"), gzipSync(JSON.stringify(records)));
    writeFileSync(join(dir, "src/index.json"), JSON.stringify({ source: { guid: "g" }, tiles: [{ tip: 1, zoom: 6, bbox: [-82, 42, -79, 45], features: records.length }] }));
    const out = join(dir, "out");
    goblin(["themed", join(dir, "src"), out], { env: { ...process.env, JOBS: "1" }, stdio: "ignore" });
    goblin(["kinds", join(dir, "src"), out], { env: { ...process.env, BLOCK_KB: "1" }, stdio: "ignore" });
    const fetch = async (url, opts) => {
      const all = readFileSync(join(out, url.slice("base".length).split("?")[0]));
      const m = /^bytes=(\d+)-(\d+)$/.exec(opts?.headers?.Range || "");
      return m ? new Response(all.subarray(+m[1], +m[2] + 1), { status: 206 }) : new Response(all);
    };
    const g = await openGoblin("base", { fetch });
    const [parts, whole, cheese, any] = await Promise.all([g.tagPlan("vending", "~cheese"), g.tagPlan("vending", "*"), g.tagPlan("vending", "cheese"), g.tagPlan("vending", "~drinks")]);
    assert.ok(parts.blocks >= 1 && parts.blocks <= 4, `cheese's parts in ${parts.blocks} blocks`);
    assert.ok(whole.blocks > 4 * parts.blocks, `not every vending machine's ${whole.blocks}`);
    assert.equal(cheese.blocks, 1, "vending=cheese: its own list, as exact as ever");
    assert.ok(any.blocks > parts.blocks);
    const osm = async (rule, tagged) => {
      forTests.use(await openGoblin("base", { fetch }));
      const { chunks: [c] } = await forTests.pois({ rules: [rule], anyKind: true, tagged, fields: ["osm"] });
      return (c.n ? new TextDecoder().decode(c.cols.osm.bytes).split("\u0001") : []).sort();
    };
    assert.deepEqual(await osm({ vending: "~cheese" }, ["vending", "~cheese"]), ["n178", "n278", "n78", "n8"]);
    assert.equal((await osm({ vending: "~sweets" }, ["vending", "~sweets"])).length, 133, "every third, but n178's");
    // (Not a list key's: every brand's blocks, the parts matched after.)
    assert.deepEqual(await osm({ brand: "~Cheese" }, ["brand", "~Cheese"]), ["n900"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The tables: has_tag(tags, 'k~part') parsed as a part, and row by row as rules' ~.
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
const asks = [];
const PLACE = { type: "Polygon", coordinates: [[[-81, 43], [-80, 43], [-80, 44], [-81, 44], [-81, 43]]] };
installTables(sqlite3, db, (q) => { if (q.place) return { outline: { geometry: PLACE, label: q.place } }; asks.push(q); return { n: 0, cols: {}, text: {}, areas: 1, read: 1, unit: "box", done: true, scan: null }; }, []);
const run = (sql) => { asks.length = 0; return db.exec({ sql, rowMode: "array", returnValue: "resultRows" }); };

test("has_tag vending~cheese: the read's rule and tag, and row by row", () => {
  run("select osm from pois where has_tag(tags, 'vending~cheese')");
  const q = asks.find((x) => x.rules);
  assert.deepEqual([q.rules, q.tagged], [[{ vending: "~cheese" }], ["vending", "~cheese"]]);
  // (A part and a value of one key: the value read, if it has the part; else nothing.)
  run("select osm from pois where has_tag(tags, 'vending~cheese') and has_tag(tags, 'vending=milk;cheese')");
  assert.deepEqual(asks.find((x) => x.rules).rules, [{ vending: "milk;cheese" }]);
  run("select osm from pois where has_tag(tags, 'vending~cheese') and has_tag(tags, 'vending=milk')");
  assert.ok(!asks.some((x) => x.rules), "none: no read");
  // (A kind key's part: not its kind, sport=~skiing.)
  run("select osm from pois where has_tag(tags, 'sport~skiing') and within(geom, 'K') limit 3");
  const s = asks.find((x) => x.rules);
  assert.ok(!s || s.rules[0].sport === "~skiing", JSON.stringify(s?.rules));
  const row = (tags, t) => db.selectValue(`select has_tag(?, ?)`, [JSON.stringify(tags), t]);
  assert.deepEqual([row({ vending: "milk; cheese" }, "vending~cheese"), row({ vending: "cheesecake" }, "vending~cheese"), row({ vending: "cheese" }, "vending~cheese"), row({ shop: "x" }, "vending~cheese")], [1, 0, 1, 0]);
  assert.equal(row({ vending: "milk;cheese" }, "vending=cheese"), 0, "= stays exact");
});
