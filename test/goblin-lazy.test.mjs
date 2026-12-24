// decodeTile's lazy (#842): records whose tags (and the tile's strings) are made only
// when asked for, as a whole decode has them; tagOf and tagsFor reading them without.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, Lazy, tagOf, tagsFor } from "../js/goblin/codec.js";
import { matchRules } from "../js/map/core/rules.js";

const recs = [];
for (let i = 0; i < 40; i++) {
  const x = -80.5 + i * 0.001, y = 43.4 + (i % 7) * 0.001, id = 100 + i;
  if (i % 4 === 0) recs.push({ t: "n", id, tags: { amenity: i % 8 ? "cafe" : "hospital", name: `Café ${i}`, "name:ja": "カフェ" }, p: [x, y] });
  if (i % 4 === 1) recs.push({ t: "w", id, tags: { highway: "residential", lanes: String(i % 3 + 1), name: `Road ${i}` }, g: { type: "LineString", coordinates: [[x, y], [x + 0.001, y + 0.001]] } });
  if (i % 4 === 2) recs.push({ t: "n", id, tags: { amenity: "cafe" }, p: [x, y] }); // (one set for many)
  if (i % 4 === 3) recs.push({ t: "r", id, tags: { type: "multipolygon", natural: "wood", ele: "300" }, g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y]]] }, m: [["w", id + 1, "outer"], ["w", id + 2, "inner"]] });
}
const bytes = encodeTile(recs);
// (As plain objects, their tags made: what a whole decode gives.)
const plain = (rs) => rs.map((r) => { const { kv, nums, st, si, own, ...rest } = r; return { ...rest, tags: r.tags }; });

test("lazy records are the whole decode's, their tags made when asked for", () => {
  const all = decodeTile(bytes);
  const lazy = decodeTile(bytes, null, { lazy: true });
  assert.ok(lazy.every((r) => r instanceof Lazy && r.own === null));
  // Each tag read without making the tags, numbers ("lanes", "ele") and all.
  for (let i = 0; i < all.length; i++) {
    for (const k of [...Object.keys(all[i].tags), "missing"]) assert.equal(tagOf(lazy[i], k), all[i].tags[k], `${i} ${k}`);
    assert.equal(lazy[i].own, null);
  }
  assert.deepEqual(plain(lazy), all);
  // (Tags set by hand stay.)
  lazy[0].tags = { x: "1" };
  assert.equal(tagOf(lazy[0], "x"), "1");
});

test("lazy with keep: the records kept, the filter shown only its keys", () => {
  const all = decodeTile(bytes);
  for (const rules of [[{ amenity: "cafe" }], [{ lanes: "2" }, { natural: "wood" }], [{ amenity: "*", name: { not: ["Café 4"] } }], [{ ele: "300" }]]) {
    const filter = matchRules(rules);
    const seen = [];
    const keep = Object.assign((tags) => { seen.push(Object.keys(tags)); return filter(tags); }, { keys: filter.keys });
    const got = decodeTile(bytes, keep, { lazy: true });
    assert.ok(got.every((r) => r.own === null), "no record's tags made");
    assert.ok(seen.every((ks) => ks.every((k) => filter.keys.includes(k))), "shown only its keys");
    assert.deepEqual(plain(got), all.filter((r) => filter(r.tags)), JSON.stringify(rules));
  }
  // A filter that doesn't say its keys sees all the tags.
  const got = decodeTile(bytes, (tags) => tags.name === "Road 5", { lazy: true });
  assert.deepEqual(plain(got), all.filter((r) => r.tags.name === "Road 5"));
});

test("tagsFor: only the keys asked for, or the whole tags", () => {
  const [r] = decodeTile(bytes, null, { lazy: true });
  assert.deepEqual(tagsFor(r, ["name", "missing"]), { name: "Café 0" });
  assert.equal(r.own, null);
  assert.deepEqual(tagsFor(r, null), { amenity: "hospital", name: "Café 0", "name:ja": "カフェ" });
  assert.deepEqual(tagsFor({ tags: { a: "1" } }, ["b"]), { a: "1" }); // (a plain record: its own)
});

test("lazy: a set's records with no numbers share its tags, as a whole decode's do", () => {
  const cafes = (rs) => rs.filter((r) => r.t === "n" && Object.keys(r.tags).length === 1);
  const [a, b] = cafes(decodeTile(bytes, null, { lazy: true }));
  assert.equal(a.tags, b.tags);
  const [c, d] = cafes(decodeTile(bytes));
  assert.equal(c.tags, d.tags);
});
