// SPDX-License-Identifier: AGPL-3.0-only
// js/sqlpage/outlines.js: a result's shapes that came as outlines, read whole when needed (#1156).
import { test } from "node:test";
import assert from "node:assert/strict";
import { outlinesOf } from "../js/sqlpage/outlines.js";

// Three rows, r1's shape in two of them; read answers with `has`, or throws.
function made(has = { r1: "A", r2: "B" }) {
  const rows = [["a", "r1"], ["b", "r2"], ["a", "r1"], ["whole", "w3"]], asked = [], filled = [];
  const coarse = [{ row: 0, col: 0, osm: "r1" }, { row: 1, col: 0, osm: "r2" }, { row: 2, col: 0, osm: "r1" }];
  const o = outlinesOf(rows, coarse, 299, { read: async (ids) => { asked.push(ids); await null; if (has instanceof Error) throw has; return new Map(Object.entries(has).filter(([id]) => ids.includes(id))); }, filled: (c) => filled.push(c.map((x) => x.row)) });
  return { rows, asked, filled, o };
}

test("outlines: some read, into every row they're in; the others still outlines", async () => {
  const { rows, asked, filled, o } = made();
  assert.deepEqual([o.left, o.of(0, 0), o.of(3, 0), o.of(0, 1)], [2, "r1", undefined, undefined]);
  await o.whole(["r1", "r1", "w3"]);
  assert.deepEqual([rows.map((r) => r[0]), asked, filled], [["A", "b", "A", "whole"], [["r1"]], [[0, 2]]]);
  assert.deepEqual([o.left, o.of(0, 0), o.of(1, 0)], [1, undefined, "r2"]);
});

test("outlines: all of them, for a download, though some are being read: none twice; then none asked for", async () => {
  const { rows, asked, o } = made();
  await Promise.all([o.whole(["r2"]), o.whole(), o.whole()]);
  assert.deepEqual([rows.map((r) => r[0]), asked, o.left], [["A", "B", "A", "whole"], [["r2"], ["r1"]], 0]);
});

test("outlines: one that can't be read is an error, and stays an outline; asked again, it's read", async () => {
  const has = { r2: "B" }, { rows, o } = made(has);
  await assert.rejects(o.whole(), /no whole shape for r1/);
  assert.deepEqual([rows.map((r) => r[0]), o.left], [["a", "B", "a", "whole"], 1]);
  has.r1 = "A";
  await o.whole();
  assert.deepEqual([rows[0][0], o.left], ["A", 0]);
  const broken = made(new Error("offline"));
  await assert.rejects(broken.o.whole(), /offline/);
  assert.equal(broken.o.left, 2);
});
