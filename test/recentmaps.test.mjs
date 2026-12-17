// Tests for the recent maps offered on a new map (js/core/recentmaps.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapRows, RECENT_MAPS } from "../js/core/recentmaps.js";

const now = Date.UTC(2026, 11, 17, 12);
const meta = (id, title, area, ago) => ({ id, title, area, created: 0, updated: now - ago, rev: 1 });

test("recent maps: the first few, newest first, with their area and when they changed", () => {
  const list = [
    meta("a", "Parks", "Guelph", 5 * 60e3),
    meta("b", "", "", 3 * 3600e3),
    meta("c", "Trails", "Banff", 30 * 3600e3),
    meta("d", "Lifts", "Whistler", 3 * 86400e3),
    meta("e", "Old", "Paris", 20 * 86400e3),
  ];
  assert.deepEqual(mapRows(list, { now, max: RECENT_MAPS }), [
    { id: "a", title: "Parks", sub: "Guelph · changed 5 min ago" },
    { id: "b", title: "Untitled map", sub: "changed 3 h ago" },
    { id: "c", title: "Trails", sub: "Banff · changed yesterday" },
    { id: "d", title: "Lifts", sub: "Whistler · changed 3 days ago" },
  ]);
  assert.equal(mapRows(list, { now }).length, 5);
  assert.deepEqual(mapRows([], { now, max: RECENT_MAPS }), []);
});
