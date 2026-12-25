import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headAndTallies, headOf, themeOf, themesFor } from "../js/goblin/themes.js";
import { columnsOf, needFromColumns } from "../js/goblin/columns.js";
import { layerFilter } from "../js/shared/filters.js";

// The theme bits a filter needs, from a head's columns, as js/goblin/index.js asks.
function fromColumns(head, filter, all) {
  const cols = columnsOf(head);
  const keys = [];
  for (;;) {
    const r = needFromColumns(filter, (k) => (keys.includes(k) ? cols.get(k) || [] : undefined), all, keys);
    if (!r?.missing) return r && r.need;
    keys.push(...r.missing);
  }
}
const allOf = (records) => [7, records.reduce((m, r) => m | (1 << themeOf(r)), 0)];

test("columns: never fewer themes than the head, for every catalog layer", () => {
  const catalog = JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url)));
  // A tile of each layer's own tags (with a name, stripped), as nodes and as ways.
  const records = catalog.flatMap((l, i) => {
    const tags = Object.fromEntries(Object.entries(l.tags).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v === "*" ? "yes" : String(v).replace(/^[<>]=?/, "")]));
    return [{ t: i % 2 ? "n" : "w", id: i, tags: { ...tags, name: `Place ${i}` } }];
  });
  const head = headOf(records);
  const all = allOf(records);
  let same = 0;
  for (const l of catalog) {
    const f = layerFilter(l);
    const h = themesFor(head, f);
    const c = fromColumns(head, f, all);
    assert.notEqual(c, null, l.id);
    assert.equal(c & h, h, `${l.id}: columns ${c}, head ${h}`);
    if (c === h) same++;
  }
  assert.ok(same > catalog.length * 0.9, `the same for ${same} of ${catalog.length}`);
});

test("columns: a filter on two keys reads both, and may read more than the head", () => {
  const records = [
    { t: "w", id: 1, tags: { waterway: "stream" } },
    { t: "w", id: 2, tags: { waterway: "river", intermittent: "yes" } },
  ];
  const head = headOf(records);
  const f = (t) => t.waterway === "stream" && t.intermittent === "yes";
  assert.equal(themesFor(head, f), 0);
  assert.equal(fromColumns(head, f, allOf(records)), 1 << themeOf(records[0])); // (each key alone can't tell)
  assert.equal(fromColumns(head, (t) => t.waterway === "canal", allOf(records)), 0);
});

test("columns: a value not kept is a maybe, and a filter that lists keys needs the head", () => {
  const records = [{ t: "n", id: 1, tags: { amenity: "cafe", opening_hours: "Mo-Fr 08:00-17:00" } }];
  const head = headOf(records);
  assert.equal(fromColumns(head, (t) => t.opening_hours === "24/7", allOf(records)), 1 << themeOf(records[0]));
  assert.equal(fromColumns(head, (t) => Object.keys(t).length > 3, allOf(records)), null);
  // A key the tile hasn't: no record has it.
  assert.equal(fromColumns(head, (t) => t.shop === "bakery", allOf(records)), 0);
  assert.equal(fromColumns(head, (t) => !t.shop, allOf(records)), 1 << themeOf(records[0]));
});

test("columns: a named thing of a kind, as exactly as the head", () => {
  const records = [
    { t: "w", id: 1, tags: { landuse: "residential" } },
    { t: "w", id: 2, tags: { natural: "water", name: "Lake" } },
  ];
  const head = headOf(records);
  const f = (t) => t.landuse === "residential" && t.name !== undefined;
  assert.equal(themesFor(head, f), 0);
  assert.equal(fromColumns(head, f, allOf(records)), 0); // (the lake's name isn't the residential area's)
  const named = [...records, { t: "w", id: 3, tags: { landuse: "residential", name: "Huron Village" } }];
  assert.equal(fromColumns(headOf(named), f, allOf(named)), 1 << themeOf(named[2]));
});

test("columns: each value's count is its records', and true and null theirs too (#585)", async () => {
  const { columnsAndCounts } = await import("../js/goblin/columns.js");
  const { sampleRecords } = await import("./columns.helper.mjs");
  const records = sampleRecords(400);
  const { head, tallies } = headAndTallies(records);
  assert.deepEqual(head, headOf(records));
  assert.equal(head.probes.reduce((n, p) => n + p[4], 0), records.length);
  const counted = columnsAndCounts(head, tallies);
  assert.ok(counted.size > 5);
  for (const [k, [entries, counts]] of counted) {
    assert.equal(counts.length, entries.length, k);
    const exact = (v) => records.filter((r) => r.tags[k] === v).length;
    const kept = entries.map((e, i) => [e[0], counts[i]]).filter(([v]) => typeof v === "string");
    for (const [v, n] of kept) assert.equal(n, exact(v), `${k}=${v}`);
    // (true: of a value not kept; null: without the key; exactly, #585.)
    const at = (v) => counts[entries.findIndex((e) => e[0] === v)] ?? 0;
    const keptValues = new Set(kept.map(([v]) => v));
    assert.equal(at(true), records.filter((r) => k in r.tags && !keptValues.has(r.tags[k])).length, `${k}: true`);
    assert.equal(at(null), records.filter((r) => !(k in r.tags)).length, `${k}: null`);
    assert.equal(counts.reduce((a, b) => a + b, 0), records.length, k);
  }
  // (sport: "Ice Hockey" kept, used often enough; each "Ice Hockey N" stripped.)
  const [sp, spCounts] = counted.get("sport");
  assert.deepEqual(sp.map((e) => e[0]).sort(), ["Ice Hockey", null, true].sort());
  assert.equal(spCounts[sp.findIndex((e) => e[0] === "Ice Hockey")], records.filter((r) => r.tags.sport === "Ice Hockey").length);
  assert.equal(spCounts[sp.findIndex((e) => e[0] === true)], records.filter((r) => /\d/.test(r.tags.sport || "")).length);
  // Without its tallies (#585): true and null each count all the probe's records, as before.
  const loose = columnsAndCounts(head);
  for (const [k, [entries, counts]] of loose) {
    assert.deepEqual(entries, counted.get(k)[0], k);
    assert.ok(counts.reduce((a, b) => a + b, 0) >= records.length, k);
  }
  assert.ok(tallies.some((t) => t), "some probe's stripped keys aren't all its records'");
  // An older head's probes haven't counts: no counts, the same entries.
  const old = { probes: head.probes.map((p) => p.slice(0, 4)) };
  for (const [k, [entries, counts]] of columnsAndCounts(old)) {
    assert.equal(counts, null);
    assert.deepEqual(entries, counted.get(k)[0]);
  }
});

test("columns: a name alone reads only the themes that may have one (#1057)", () => {
  const records = [
    { t: "n", id: 1, tags: { amenity: "cafe", name: "Bean" } }, { t: "n", id: 2, tags: { amenity: "bench" } },
    { t: "w", id: 3, tags: { building: "yes" } }, { t: "w", id: 4, tags: { highway: "residential", name: "Main Street" } },
    { t: "w", id: 5, tags: { natural: "wood" } }, { t: "n", id: 6, tags: { "addr:housenumber": "5" } },
  ];
  const head = headOf(records), all = allOf(records);
  const named = records.filter((r) => r.tags.name).reduce((m, r) => m | (1 << themeOf(r)), 0);
  assert.notEqual(named, all[1]);
  for (const tags of [{ name: "Bean" }, { name: "*" }, { name: "Bean", amenity: "cafe" }, { name: "*", highway: "*" }]) {
    const f = layerFilter({ tags }), h = themesFor(head, f), c = fromColumns(head, f, all);
    assert.equal(c & h, h, JSON.stringify(tags));
    assert.equal(c & ~named, 0, JSON.stringify(tags));
  }
  // A tile with nothing named: nothing.
  const plain = records.filter((r) => !r.tags.name);
  assert.equal(fromColumns(headOf(plain), layerFilter({ tags: { name: "Bean" } }), allOf(plain)), 0);
});
