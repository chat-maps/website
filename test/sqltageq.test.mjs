// The SQL page's tags ->> 'key' = 'value', as tag_is(tags, 'key=value') (js/sql/tageq.js),
// which pois' tag index takes as it takes has_tag (#748). Text in, text out: nothing of
// tables.js's (its tag_is, and the rewrites against the tables: sqltageqplan.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
const { tagEqAsTagIs } = await import("../js/sql/tageq.js");

test("tagEqAsTagIs: tags ->> 'k' = 'v' (or ==, a $. path, an alias) as tag_is", () => {
  assert.equal(tagEqAsTagIs("select osm from pois where tags ->> 'amenity' = 'cafe'"), "select osm from pois where tag_is(tags, 'amenity=cafe')");
  assert.equal(tagEqAsTagIs("select * from pois p where p.tags->>'$.\"addr:street\"'=='King' and 1"), "select * from pois p where tag_is(p.tags, 'addr:street=King') and 1");
  assert.equal(tagEqAsTagIs("where not tags ->> '$.name' = 'O''Brien' or x"), "where not tag_is(tags, 'name=O''Brien') or x");
  assert.equal(tagEqAsTagIs("select * from pois where (tags ->> 'a' = 'b') and tags ->> 'c' = 'd'"), "select * from pois where (tag_is(tags, 'a=b')) and tag_is(tags, 'c=d')");
});

// Only in a where or an on: elsewhere SQLite's ->> is quicker than tag_is (JSON read in JS).
test("tagEqAsTagIs: only in a where or an on, not a select's columns", () => {
  assert.equal(tagEqAsTagIs("select (tags ->> 'a' = 'b'), tags ->> 'c' = 'd' as e from pois"), "select (tags ->> 'a' = 'b'), tags ->> 'c' = 'd' as e from pois");
  assert.equal(tagEqAsTagIs("select tags ->> 'a' = 'b' as x from pois where tags ->> 'c' = 'd' order by tags ->> 'e' = 'f'"), "select tags ->> 'a' = 'b' as x from pois where tag_is(tags, 'c=d') order by tags ->> 'e' = 'f'");
  assert.equal(tagEqAsTagIs("select * from pois a join pois b on b.tags ->> 'k' = 'v' and b.osm = a.osm"), "select * from pois a join pois b on tag_is(b.tags, 'k=v') and b.osm = a.osm");
  // (A CTE's where, and a subquery's in a where.)
  assert.equal(tagEqAsTagIs("with x as (select tags ->> 'o' = 'y' as o from junctions where tags ->> 'h' = 'r') select * from x"), "with x as (select tags ->> 'o' = 'y' as o from junctions where tag_is(tags, 'h=r')) select * from x");
  assert.equal(tagEqAsTagIs("select 1 from pois a where exists (select 1 from pois s where s.tags ->> 'h' is not null)"), "select 1 from pois a where exists (select 1 from pois s where tag_is(s.tags, 'h'))");
  // (A case in the where: still the where's.)
  assert.equal(tagEqAsTagIs("select 1 from pois where case when tags ->> 'a' = 'b' then 1 end"), "select 1 from pois where case when tag_is(tags, 'a=b') then 1 end");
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
