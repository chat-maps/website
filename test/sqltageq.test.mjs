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

test("tagEqAsTagIs: brackets, the value first, json_extract, is not null (#867)", () => {
  assert.equal(tagEqAsTagIs("where (tags ->> 'amenity') = 'townhall'"), "where tag_is(tags, 'amenity=townhall')");
  assert.equal(tagEqAsTagIs("where ((p.tags->>'a')) == 'b' or x"), "where tag_is(p.tags, 'a=b') or x");
  assert.equal(tagEqAsTagIs("where 'townhall' = tags ->> 'amenity' and x"), "where tag_is(tags, 'amenity=townhall') and x");
  assert.equal(tagEqAsTagIs("where JSON_EXTRACT(p.tags, '$.\"addr:city\"') = 'Kitchener'"), "where tag_is(p.tags, 'addr:city=Kitchener')");
  assert.equal(tagEqAsTagIs("where 'b' = (json_extract(tags, '$.a'))"), "where tag_is(tags, 'a=b')");
  assert.equal(tagEqAsTagIs("where tags ->> 'leisure' is not null and y"), "where tag_is(tags, 'leisure') and y");
  assert.equal(tagEqAsTagIs("where (tags ->> 'a') notnull"), "where tag_is(tags, 'a')");
  assert.equal(tagEqAsTagIs("where json_extract(tags, '$.a') not null"), "where tag_is(tags, 'a')");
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
    "where count(tags ->> 'a') = 'b'", // (a function's brackets)
    "where json_extract(tags, 'a') = 'b'", // (not a path: an error)
    "where json_extract(tags, '$.a', '$.b') = 'b'",
    "where 'x' || 'b' = tags ->> 'a'",
    "where 'b' = tags ->> 'a' collate nocase",
    "where tags ->> 'a' is not null = 0",
    "where tags ->> 'a' is null",
    "where tags ->> 'a' is not 'b'",
    "where tags ->> 'a=b' is not null",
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
  // (No =: the key's there, as ->> is not null: 1 or 0, never NULL.)
  assert.equal(tagIs(t, "amenity"), 1);
  assert.equal(tagIs(t, "shop"), 0);
  assert.equal(tagIs(JSON.stringify({ a: null }), "a"), 0);
  assert.equal(tagIs(null, "amenity"), 0);
});
