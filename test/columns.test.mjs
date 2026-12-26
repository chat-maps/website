import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headOf, themeOf, themesFor } from "../js/goblin/themes.js";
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

test("columns: each kept value, true and null are there just when a record has it so", async () => {
  const { sampleRecords } = await import("./columns.helper.mjs");
  const records = sampleRecords(400), head = headOf(records), cols = columnsOf(head);
  assert.equal(head.probes.reduce((n, p) => n + p[4], 0), records.length);
  assert.ok(cols.size > 5);
  for (const [k, entries] of cols) {
    const kept = new Set(entries.map((e) => e[0]).filter((v) => typeof v === "string"));
    for (const v of kept) assert.ok(records.some((r) => r.tags[k] === v), `${k}=${v}`);
    // (true: a value not kept; null: without the key.)
    const has = (v) => entries.some((e) => e[0] === v);
    assert.equal(has(true), records.some((r) => k in r.tags && !kept.has(r.tags[k])), `${k}: true`);
    if (records.some((r) => !(k in r.tags))) assert.ok(has(null), `${k}: null`);
  }
  // (sport: "Ice Hockey" kept, used often enough; each "Ice Hockey N" stripped.)
  assert.deepEqual(cols.get("sport").map((e) => e[0]).sort(), ["Ice Hockey", null, true].sort());
  // An older head's probes haven't their records' counts: the same entries.
  assert.deepEqual(columnsOf({ probes: head.probes.map((p) => p.slice(0, 4)) }), cols);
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
