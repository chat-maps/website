// decodeTile's lazy (#842): records whose tags (and the tile's strings) are made only
// when asked for, as a whole decode has them; tagOf and tagsFor reading them without; and
// their shapes, members and links too, from a scan of the tile as numbers (#999).
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeTile, decodeTile, scanTile, recordsOf, Lazy, tagOf, tagsFor } from "../js/goblin/codec.js";
import { matchRules } from "../js/shared/rules.js";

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
// (Its fields as a whole decode has them, those it has: each made as it's read, #999.)
const FIELDS = ["t", "id", "tags", "g", "b", "p", "pt", "tl", "wz", "ca", "cl", "o", "m", "pa", "j"];
const plain = (rs) => rs.map((r) => Object.fromEntries(FIELDS.map((k) => [k, r[k]]).filter(([, v]) => v !== undefined)));
const whole = (rs) => rs.map((r) => Object.fromEntries(FIELDS.map((k) => [k, r[k]]).filter(([, v]) => v !== undefined)));

test("lazy records are the whole decode's, their tags made when asked for", () => {
  const all = decodeTile(bytes);
  const lazy = decodeTile(bytes, null, { lazy: true });
  assert.ok(lazy.every((r) => r instanceof Lazy && r.own === null));
  // Each tag read without making the tags, numbers ("lanes", "ele") and all.
  for (let i = 0; i < all.length; i++) {
    for (const k of [...Object.keys(all[i].tags), "missing"]) assert.equal(tagOf(lazy[i], k), all[i].tags[k], `${i} ${k}`);
    assert.equal(lazy[i].own, null);
  }
  assert.deepEqual(plain(lazy), whole(all));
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
    assert.deepEqual(plain(got), whole(all.filter((r) => filter(r.tags))), JSON.stringify(rules));
  }
  // A filter that doesn't say its keys sees all the tags.
  const got = decodeTile(bytes, (tags) => tags.name === "Road 5", { lazy: true });
  assert.deepEqual(plain(got), whole(all.filter((r) => r.tags.name === "Road 5")));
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

// Every field, as a tile's records may have them: outlines, members, parents and junctions,
// a lake's zoom and area, a squared building's ring.
const every = [];
for (let i = 0; i < 30; i++) {
  const x = -80.5 + i * 0.002, y = 43.4 + (i % 5) * 0.001, id = 500 + i;
  if (i % 5 === 0) every.push({ t: "w", id, tags: { highway: "primary", name: `Road ${i}` }, g: { type: "LineString", coordinates: [[x, y], [x + 0.001, y], [x + 0.001, y + 0.002]] }, pa: [9000 + i], j: [[0, 7000 + i], [2, 7100 + i]] });
  if (i % 5 === 1) every.push({ t: "r", id, tags: { type: "route", route: "bus", ref: String(i) }, m: [["w", 500 + i - 1, ""], ["n", 600 + i, "stop"]], o: { type: "Polygon", coordinates: [[[x, y], [x + 0.003, y], [x + 0.003, y + 0.003], [x, y]]] }, p: [x, y] });
  if (i % 5 === 2) every.push({ t: "w", id, tags: { natural: "water", ele: String(200 + i) }, g: { type: "Polygon", coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] }, tl: true, wz: 9, ca: 40 + i });
  if (i % 5 === 3) every.push({ t: "n", id, tags: { amenity: "cafe", name: `Café ${i}` }, p: [x, y], pt: 3 + i });
  if (i % 5 === 4) every.push({ t: "w", id, tags: { building: "yes" }, g: { type: "MultiPolygon", coordinates: [[[[x, y], [x + 0.0005, y], [x + 0.0005, y + 0.0005], [x, y]]], [[[x + 0.001, y], [x + 0.0012, y], [x + 0.0012, y + 0.0002], [x + 0.001, y]]]] }, pa: [9100 + i] });
}
const everyBytes = encodeTile(every);

test("lazy: every field as a whole decode's, outlines, members, links and lakes too, read in any order", () => {
  const all = decodeTile(everyBytes);
  const lazy = decodeTile(everyBytes, null, { lazy: true });
  assert.ok(all.some((r) => r.m) && all.some((r) => r.pa) && all.some((r) => r.j) && all.some((r) => r.o) && all.some((r) => r.wz !== undefined) && all.some((r) => r.pt !== undefined));
  // (Last first: each from where it is in the tile, whatever was read before.)
  for (let i = all.length - 1; i >= 0; i--) assert.deepEqual(plain([lazy[i]])[0], whole([all[i]])[0], String(i));
  const filter = matchRules([{ highway: "*" }, { route: "*" }]);
  const kept = decodeTile(everyBytes, Object.assign((tags, t, id) => filter(tags, t, id), { keys: filter.keys }), { lazy: true });
  assert.deepEqual(plain(kept), whole(all.filter((r) => filter(r.tags))));
});

test("scanned elsewhere: scanTile's numbers, sent as a worker sends them, make the same records", () => {
  for (const b of [bytes, everyBytes]) {
    const all = decodeTile(b);
    // (structuredClone: what postMessage does to them, and recordsOf with the tile's own bytes.)
    const rs = recordsOf(structuredClone(scanTile(b)), b);
    assert.equal(rs.of, all.length);
    assert.deepEqual(plain(rs), whole(all));
  }
});

test("a filter says what it is (its spec), so a worker can make the same one", async () => {
  const { filterFor, makeFilter } = await import("../js/shared/filters.js");
  const spec = ["rules", [{ amenity: "cafe" }]];
  const f = filterFor(spec);
  assert.deepEqual(f.spec, spec);
  const g = makeFilter(structuredClone(f.spec));
  for (const tags of [{ amenity: "cafe" }, { amenity: "bar" }, {}]) assert.equal(g(tags, "node", 1), f(tags, "node", 1));
});
