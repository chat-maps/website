// SPDX-License-Identifier: AGPL-3.0-only
// What reaches each smallest square (#1391, tools/goblin-rs/src/reach.rs): with the lists, a
// place's query has the same rows as without, and reads less; of a build, and of a region's cut.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { openEngine } from "../../js/sqlwasm/engine.js";
import { ask, built, cutter } from "./cut.helper.mjs";

// (Numbers as random as they need to be, the same each run.)
let seed = 5;
const some = (a, b) => a + ((seed = (seed * 48271) % 2147483647) / 2147483647) * (b - a);
const ring = (x, y, r, n) => { const l = Array.from({ length: n }, (_, i) => { const t = (i / n) * 2 * Math.PI, k = r * some(0.5, 1); return [x + k * Math.cos(t), y + 0.7 * k * Math.sin(t)]; }); return [...l, l[0]]; };

// A tile of zoom 6, in it one of 8, in that four of 10, one of them with some of 12; and one of 8 beside.
// (More than a cut holds at once, tiles.rs SCAN_MOST.)
const cells = [[6, 17, 23], [8, 70, 92], [8, 71, 92], [10, 282, 370], [10, 280, 368], [10, 281, 369], [10, 281, 370], [12, 1129, 1481], [12, 1130, 1481], [12, 1129, 1482]];
let id = 0;
/** Things of a tile's size, in and around its box: points, lines, areas (some with a hole, some huge). */
function things([w, s, e, n], many) {
  const size = e - w, at = () => [some(w - size / 4, e + size / 4), some(s - size / 6, n + size / 6)];
  return Array.from({ length: many }, (_, i) => {
    const [x, y] = at(), r = size * some(0.02, 0.6), tags = { natural: ["wood", "water"][i % 2], name: `T${id}` }, base = { id: ++id, tags };
    const of = (t, type, coordinates) => { const l = type === "LineString" ? coordinates : coordinates[0], b = (f, k) => l.reduce((a, p) => f(a, p[k]), l[0][k]); return { t, ...base, p: [x, y], b: [b(Math.min, 0), b(Math.min, 1), b(Math.max, 0), b(Math.max, 1)], g: { type, coordinates } }; };
    if (i % 4 === 0) return { t: "n", ...base, p: [some(w, e), some(s, n)] };
    if (i % 4 === 1) return of("w", "LineString", ring(x, y, r, 7).slice(0, -1));
    const huge = i % 8 === 3, area = ring(x, y, r, huge ? 3000 : 9);
    return of(i % 8 === 2 ? "r" : "w", "Polygon", i % 8 === 2 ? [area, ring(x, y, r * 0.3, 6).reverse()] : [area]);
  });
}
const tiles = cells.map(([zoom, x, y], i) => ({ tip: i + 1, zoom, bbox: boxOf(zoom, x, y), records: things(boxOf(zoom, x, y), 60) }));

const [w, s, e, n] = boxOf(8, 70, 92);
const kinds = [
  () => ({ type: "Point", coordinates: [some(w, e), some(s, n)] }),
  () => ({ type: "Polygon", coordinates: [ring(some(w, e), some(s, n), some(0.001, 0.3), 6)] }),
  () => ({ type: "LineString", coordinates: [[some(w, e), some(s, n)], [some(w, e), some(s, n)]] }),
  () => { const [x, y] = [some(w, e), some(s, n)]; return { type: "Polygon", coordinates: [ring(x, y, 0.2, 9), ring(x, y, 0.05, 5).reverse()] }; },
];
const queries = Array.from({ length: 60 }, (_, i) => {
  const g = JSON.stringify(kinds[i % 4]()), place = i % 3 === 2 ? `around('${g}', ${Math.round(some(1, 3000))})` : `'${g}'`;
  return `select osm from pois where ${i % 5 === 4 ? "tags ->> 'natural' = 'water' and " : ""}intersects(shape, ${place})`;
});

const wasm = new WebAssembly.Module(readFileSync(new URL("../../js/sqlwasm/furfle_sql.wasm", import.meta.url)));
/** The engine on a folder's files: { rows(query), sorted; read: { files (a set), bytes } }. index: its index.json, if another. */
function engine(dir, index = null) {
  const read = { files: new Set(), bytes: 0 };
  const e = openEngine(wasm, (wants) => wants.map(([file, at, n]) => {
    const all = file === "index.json" && index ? Buffer.from(JSON.stringify(index)) : readFileSync(join(dir, file)), b = n === null ? all : all.subarray(at, at + n);
    read.files.add(file);
    read.bytes += b.length;
    return b;
  }));
  return { read, rows: (q) => e.query(q).rows.map((r) => r[0]).sort() };
}
const json = (...p) => JSON.parse(readFileSync(join(...p), "utf8"));
const without = (dir) => { const { reach, ...index } = json(dir, "index.json"); assert.ok(reach.pages.length && reach.parts.length); return index; };

test("what's in a place, by its squares' lists: as without them, and less read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "square-lists-"));
  try {
    const out = await built(dir, tiles, { block: 1000 });
    assert.equal(json(out, "index.json").reach.pages.length, json(out, "index.json").tiles.pieces.list.length);
    let [found, bytes, plain] = [0, 0, 0];
    for (const q of queries) {
      const a = engine(out), b = engine(out, without(out)), rows = a.rows(q);
      assert.deepEqual(rows, b.rows(q), q);
      assert.ok(!b.read.files.has("reach.0.bin"));
      [found, bytes, plain] = [found + rows.length, bytes + a.read.bytes, plain + b.read.bytes];
    }
    assert.ok(found > 1000, `${found} rows`);
    assert.ok(bytes < plain * 0.9, `${bytes} bytes read, ${plain} without them`);
    // One engine, asked them all: a square's list is read once.
    const one = engine(out), other = engine(out, without(out));
    for (const q of queries) assert.deepEqual(one.rows(q), other.rows(q), q);

    // A cut has its own, of its own tiles; and asked in it, the same as the build.
    const c = await cutter(out);
    try {
      const at = join(dir, "cut"), box = [w + 0.2, s + 0.2, e - 0.3, n - 0.2];
      await c.cut(box, at, "--no-names");
      assert.ok(existsSync(join(at, "reach.0.bin")) && !c.asked.some(([p]) => p.includes("reach")), "made, not copied");
      assert.equal(json(at, "index.json").region.reach, true);
      assert.ok(json(at, "region.json").files["reach.pages.bin"]);
      // (Places in the cut's box.)
      const inside = Array.from({ length: 24 }, (_, i) => `select osm from pois where intersects(shape, '${JSON.stringify(i % 2 ? { type: "Point", coordinates: [some(box[0], box[2]), some(box[1], box[3])] } : { type: "Polygon", coordinates: [ring(some(box[0] + 0.1, box[2] - 0.1), some(box[1] + 0.1, box[3] - 0.1), 0.05, 6)] })}')`);
      const whole = engine(out);
      [bytes, plain] = [0, 0];
      for (const q of inside) {
        const mine = engine(at), bare = engine(at, without(at)), rows = mine.rows(q);
        assert.deepEqual(rows, whole.rows(q), q);
        assert.deepEqual(rows, bare.rows(q), q);
        [bytes, plain] = [bytes + mine.read.bytes, plain + bare.read.bytes];
      }
      assert.ok(bytes < plain * 0.9, `${bytes} bytes read of the cut, ${plain} without its lists`);
      assert.deepEqual((await ask(at, inside[0])).map((r) => r.osm).sort(), whole.rows(inside[0]));
      // One that says nothing of its own: the lists in its index.json are the build's, and aren't read.
      const old = join(dir, "old");
      cpSync(at, old, { recursive: true });
      const index = json(at, "index.json");
      delete index.region.reach;
      writeFileSync(join(old, "index.json"), JSON.stringify(index));
      const e2 = engine(old);
      for (const q of inside) assert.deepEqual(e2.rows(q), whole.rows(q), q);
      assert.ok(![...e2.read.files].some((f) => f.startsWith("reach")));
    } finally { c.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
