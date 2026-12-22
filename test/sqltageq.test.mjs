// The SQL page's tags ->> 'key' = 'value', as tag_is(tags, 'key=value') (js/sql/tageq.js),
// which pois' tag index takes as it takes has_tag (#748).
import test from "node:test";
import assert from "node:assert/strict";
globalThis.onmessage = null; // (tables.js's reader is a worker's)
const { tagEqAsTagIs } = await import("../js/sql/tageq.js");
const { tagIs } = await import("../js/sql/tables.js");

test("tagEqAsTagIs: tags ->> 'k' = 'v' (or ==, a $. path, an alias) as tag_is", () => {
  assert.equal(tagEqAsTagIs("select osm from pois where tags ->> 'amenity' = 'cafe'"), "select osm from pois where tag_is(tags, 'amenity=cafe')");
  assert.equal(tagEqAsTagIs("select * from pois p where p.tags->>'$.\"addr:street\"'=='King' and 1"), "select * from pois p where tag_is(p.tags, 'addr:street=King') and 1");
  assert.equal(tagEqAsTagIs("where not tags ->> '$.name' = 'O''Brien' or x"), "where not tag_is(tags, 'name=O''Brien') or x");
  assert.equal(tagEqAsTagIs("select (tags ->> 'a' = 'b'), tags ->> 'c' = 'd' as e"), "select (tag_is(tags, 'a=b')), tag_is(tags, 'c=d') as e");
});

test("tagEqAsTagIs: left as it is where it could mean something else", () => {
  for (const q of [
    "where 'x' || tags ->> 'a' = 'b'", // ((… || tags) ->> 'a') = 'b'
    "where tags ->> 'a' = 'b' || 'c'", // (= 'bc')
    "where tags ->> 'a' = 'B' collate nocase",
    "where tags ->> 'a' = :v", // (not a string literal: a number would differ)
    "where tags ->> 'a' = 5",
    "where tags ->> '$.a.b' = 'c'", // (a path, not a key)
    "where tags ->> 'a=b' = 'c'", // (= in the key)
    "where x = tags ->> 'a' = 'b'", // ((x = …) = 'b')
    "where tags -> 'a' = 'b'",
    "select 'tags ->> ''a'' = ''b''' -- tags ->> 'a' = 'b'",
  ]) assert.equal(tagEqAsTagIs(q), q, q);
});

test("tag_is: ->>'s =, NULL where the key isn't there", () => {
  const t = JSON.stringify({ amenity: "cafe", n: 5, o: { a: 1 } });
  assert.equal(tagIs(t, "amenity=cafe"), 1);
  assert.equal(tagIs(t, "amenity=bar"), 0);
  assert.equal(tagIs(t, "shop=bakery"), null);
  assert.equal(tagIs(null, "amenity=cafe"), null);
  assert.equal(tagIs(t, "n=5"), 0); // (5 = '5': not in SQLite)
  assert.equal(tagIs(t, 'o={"a":1}'), 1);
});
