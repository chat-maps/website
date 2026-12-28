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
