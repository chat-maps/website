// Coarse lines (#1197): a by-kind copy's block of lines has a coarse twin, after its kind's
// blocks, its place and bytes on the block's ref ([11]: [at, bytes]), its lines simplified within
// the build's coarse error (themed.rs TOL_C, ~290 m) and "@length" their whole length; a
// region's cut copies each twin where it was, trimmed as its block is. (Not on a top ref: kinds.json's, the root's, say no
// more than they did, so a small cut's, its blocks all top refs, say none.) The reader, asked
// for coarseShapes, reads a twin in its block's place: its lines "@coarse", their shapes, when
// shapesFor asks, the block's.
import { decodeList } from "../../js/goblin/kindlist.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, openSync, readSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpackSync, dictsIn } from "../../tools/goblin/pack.mjs";
import { decodeTile } from "../../js/goblin/codec.js";
import { decodeRoot } from "../../js/goblin/kindsroot.js";
import { boxOf } from "../../js/goblin/tilesbin.js";
import { geometryLength, measure } from "../../js/shared/measure.js";
import { openGoblin } from "../../js/goblin/index.js";
import { layerFilter } from "../../js/shared/filters.js";
import { folderFetch } from "../goblin.helper.mjs";
import { built, cutter } from "./cut.helper.mjs";

// Rivers that wiggle within ~10 m of a straight line, 300 points, ~33 km each, in a grid.
const records = [];
for (let i = 0; i < 60; i++) {
  const x = -82 + (i % 10) * 0.4, y = 42 + Math.floor(i / 10) * 0.3;
  const coordinates = Array.from({ length: 300 }, (_, k) => [x + k * 1e-3, y + (k % 2 ? 1e-4 : 0)].map((v) => Math.round(v * 1e7) / 1e7));
  records.push({ t: "w", id: i + 1, tags: { waterway: "river", name: `River ${i}` }, g: { type: "LineString", coordinates } });
}
const byId = new Map(records.map((r) => [r.id, r]));

// The copy's blocks, from its top refs down through its directories: { at, len, twin: { at, len } }.
function blocksOf(dir, starts, top) {
  const dict = dictsIn(dir);
  const read = (at, n) => {
    const i = starts.findLastIndex((s) => s <= at), buf = Buffer.alloc(n);
    const fd = openSync(join(dir, `kinds.${i}.pack`), "r");
    readSync(fd, buf, 0, n, at - starts[i]);
    return buf;
  };
  const out = [];
  const walk = (refs, [B, D]) => {
    for (const r of refs) {
      const b = r[6] ?? B, d = r[7] ?? D, at = (r[4] ? d : b) + r[1];
      if (r[4] === 0) out.push({ at, len: r[2], twin: r[11] && { at: b + r[11][0], len: r[11][1] } });
      else walk(decodeList(unpackSync(read(at, r[2]), dict)), [b, d]);
    }
  };
  walk(top, [0, 0]);
  return { out, read, dict };
}
const starting = (parts) => parts.map((p) => (typeof p === "number" ? p : p.start));

function twinsHold({ out, read, dict }, twinOf = null) {
  const twins = (twinOf ? out.map((b) => ({ ...b, twin: twinOf.get(b.at) })) : out).filter((b) => b.twin);
  assert.ok(twins.length > 1, `twins: ${twins.length} of ${out.length} blocks`);
  for (const b of twins) {
    const full = decodeTile(unpackSync(read(b.at, b.len), dict)), coarse = decodeTile(unpackSync(read(b.twin.at, b.twin.len), dict));
    assert.deepEqual(coarse.map((r) => r.id), full.map((r) => r.id));
    for (const [i, r] of coarse.entries()) {
      const was = full[i].g.coordinates, now = r.g.coordinates;
      assert.ok(now.length < 10 && now.length < was.length, `${now.length} points of ${was.length}`);
      assert.deepEqual([now[0], now.at(-1)], [was[0], was.at(-1)], "its ends");
      // (Its whole length, from the shape as the build had it: the fixture's points, not yet on the
      // tile grid, ~0.6 m, as a real build's are.)
      const length = geometryLength(full[i].g);
      assert.ok(Math.abs(+r.tags["@length"] - length) < length * 1e-3, `its whole length: ${r.tags["@length"]}, against ${length}`);
      assert.equal(full[i].tags["@length"], undefined, "the block as it was");
      assert.equal(byId.get(r.id).tags.name, r.tags.name);
    }
  }
}

test("coarse lines: a block of lines has a coarse twin after it, and a cut keeps it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coarse-lines-"));
  let c;
  try {
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records }], { kinds: { BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2", CUT_KB: "0.5", PART_MAX: "8000" } });
    const index = JSON.parse(readFileSync(join(out, "index.json")));
    const whole = JSON.parse(readFileSync(join(out, index.kinds.index)));
    assert.ok(whole.refs.every((r) => r[11] == null), "no top ref says its twin");
    const blocks = blocksOf(out, starting(whole.parts), whole.refs);
    twinsHold(blocks);
    // (A kind's twins after its blocks: none between two of its blocks.)
    const ends = blocks.out.map((b) => [b.at, b.at + b.len]), twins = blocks.out.filter((b) => b.twin).map((b) => b.twin.at);
    assert.ok(twins.every((t) => ends.every(([a, z]) => t < a || t >= z)) && Math.min(...twins) >= Math.max(...ends.map(([, z]) => z)), "twins after the blocks");
    // (A cut of half of them: its own trees over the blocks it keeps, each twin with its block.)
    c = await cutter(out);
    const cut = join(dir, "cut");
    await c.cut([-82.1, 41.9, -80.1, 43.9], cut, "--no-names", "--kind-index");
    const root = decodeRoot(unpackSync(readFileSync(join(cut, "kinds.root.bin"))));
    assert.ok(root.refs.every((r) => r[4] === 0), "a small cut: its blocks its top refs");
    const twinOf = new Map(blocks.out.map((b) => [b.at, b.twin]));
    const kept = blocksOf(cut, root.parts, root.refs);
    assert.ok(kept.out.length < blocks.out.length && kept.out.every((b) => twinOf.has(b.at)), "the build's blocks, some");
    twinsHold(kept, twinOf);
  } finally {
    await c?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coarse lines: a query asking for coarse shapes reads the twins, and shapesFor the blocks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coarse-read-"));
  try {
    const out = await built(dir, [{ tip: 1, zoom: 5, bbox: boxOf(5, 8, 11), records }], { kinds: { BLOCK_KB: "1", DIR_KB: "0.3", ROOT: "2", TOP: "2" } });
    const open = async () => openGoblin("base", { fetch: await folderFetch(out, "base"), kinds: 1, choose: false });
    const q = { bbox: [-83, 41, -77, 45], filter: layerFilter({ tags: { waterway: "river" } }) };
    // (Its blocks' reads, or their twins': kb, kc. A key's read is its bytes and the gap before it.)
    const read = (fc) => fc.stats.reads.filter((r) => /\|k[bc]\d/.test(r[0])).reduce((n, r) => n + r[1], 0);
    const full = await (await open()).query(q);
    assert.ok(full.stats.kinds, "by the copy");
    assert.equal(full.features.length, records.length);
    assert.ok(full.features.every((f) => f.properties["@coarse"] === undefined && f.geometry.coordinates.length === 300));
    const g = await open();
    const coarse = await g.query({ ...q, coarseShapes: true });
    assert.deepEqual(coarse.features.map((f) => f.id), full.features.map((f) => f.id));
    // (A twin, a quarter smaller at least, as the build keeps them; real lines more, these regular.)
    assert.ok(read(coarse) <= read(full) * 0.75, `read ${read(coarse)} bytes, against ${read(full)}`);
    const lengthOf = new Map(full.features.map((f) => [f.id, geometryLength(f.geometry)]));
    for (const f of coarse.features) {
      assert.equal(f.properties["@coarse"], g.info.coarse);
      assert.ok(f.geometry.coordinates.length < 10);
      assert.ok(Math.abs(+f.properties["@length"] - lengthOf.get(f.id)) < lengthOf.get(f.id) * 1e-3);
    }
    // (Measured as the build said: its whole length, not the coarse line's.)
    measure(coarse);
    for (const f of coarse.features) assert.equal(f.properties._length, +f.properties["@length"]);
    // Zoomed in: the shapes, from the blocks.
    const some = coarse.features.slice(0, 7);
    const { stats } = await g.shapesFor(some);
    assert.ok(stats.reads.length > 0);
    const byId = new Map(full.features.map((f) => [f.id, f]));
    for (const f of some) {
      assert.equal(f.properties["@coarse"], undefined);
      assert.deepEqual(f.geometry, byId.get(f.id).geometry);
    }
    assert.ok(coarse.features.slice(7).every((f) => f.properties["@coarse"] !== undefined), "the rest as they were");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
