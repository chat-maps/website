// SPDX-License-Identifier: AGPL-3.0-only
// The SQL engine (tools/sql-rs, as the page's WASM) on a small build. What a condition finds,
// SQLite says: the same query of the table's rows copied into a table of its own, where
// nothing is handed to the engine.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openSql } from "../tools/sql/index.mjs";
import { TABLES as HELP, META } from "../js/sqlpage/help.js";
import { labelPoint, geometryArea, lineLength } from "../js/shared/measure.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { served } from "./goblin.helper.mjs";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const line = (...c) => ({ type: "LineString", coordinates: c });
const node = (id, tags, x, y) => ({ t: "n", id, tags, p: [x, y] });
const way = (id, tags, g, more = {}) => ({ t: "w", id, tags, g, ...more });
const records = [];
// Town halls, cafés and parks, some with two of the kinds; a few named, one name often.
for (let i = 0; i < 180; i++) {
  const tags = { amenity: ["townhall", "cafe", "library"][i % 3] };
  if (i % 4 === 1) tags.leisure = "park";
  if (i % 5 === 2) { delete tags.amenity; tags.leisure = "pitch"; }
  if (i % 6 === 5) tags.craft = "brewery";
  if (i % 9 === 4) tags.microbrewery = "yes";
  if (i % 7 === 3) tags.name = i % 2 ? "Mud Lake" : `Lake ${i}`;
  if (i % 8 === 1) tags.wikidata = `Q${i}`;
  const x = -80.55 + (i % 30) * 0.005, y = 43.35 + Math.floor(i / 30) * 0.02;
  records.push(i % 2 ? node(i + 1, tags, x, y) : way(i + 1, tags, square(x, y, 0.0002 + (i % 11) * 0.0003)));
}
// (Values the engine's tags read as something else.)
[{ amenity: "*" }, { shop: "~x" }, { amenity: "" }, { "a~b": "1", shop: "a" }, { amenity: "vending_machine", vending: "milk;cheese" }, { amenity: "it's" }].forEach((t, i) => records.push(node(901 + i, t, -80.5, 43.45 + i * 0.001)));
// Streets that share node 1, one of them with two of the kinds.
[{ highway: "footway", railway: "platform" }, { highway: "footway" }, { railway: "platform" }, { highway: "primary" }, { railway: "platform", highway: "footway", name: "P2" }].forEach((t, i) =>
  records.push(way(1001 + i, t, line([-80.5, 43.4], [-80.5 + i * 0.001 + 0.001, 43.41], [-80.5 + i * 0.001 + 0.001, 43.42]), { j: [0, 2] })));
// An L-shaped park, a bent road, a closed one.
const L = { type: "Polygon", coordinates: [[[-80.45, 43.3], [-80.41, 43.3], [-80.41, 43.301], [-80.449, 43.301], [-80.449, 43.33], [-80.45, 43.33], [-80.45, 43.3]]] };
records.push(way(2001, { leisure: "garden", name: "L" }, L));
records.push(way(2002, { highway: "track" }, line([-80.45, 43.34], [-80.45, 43.35], [-80.44, 43.35]), { j: [0, 1, 2] }));
records.push(way(2003, { highway: "raceway" }, line([-80.43, 43.34], [-80.43, 43.35], [-80.42, 43.35], [-80.43, 43.34]), { j: [0, 3] }));
// (A route whose own point isn't its ways' middle.)
for (let i = 0; i < 10; i++) records.push(way(3001 + i, { highway: "secondary" }, line([-80.58 + i * 0.03, 43.47], [-80.55 + i * 0.03, 43.47])));
records.push({ t: "r", id: 7, tags: { type: "route", route: "bus", name: "Long Route" }, p: [-80.35, 43.47], b: [-80.58, 43.47, -80.28, 43.47], m: Array.from({ length: 10 }, (_, i) => ["w", 3001 + i, i ? "" : "start"]) });
// (One the build made a shape of; the one before has none, so it's its point, #1090.)
const long = line([-80.58, 43.485], [-80.28, 43.485]);
records.push({ t: "r", id: 8, tags: { type: "route", route: "tram" }, p: [-80.43, 43.485], b: [-80.58, 43.485, -80.28, 43.485], g: long });
// A lake of 4000 points: its shape is kept apart from it.
const lake = Array.from({ length: 4001 }, (_, i) => [-80.4 + 0.02 * Math.cos((i % 4000) / 2000 * Math.PI), 43.4 + 0.01 * Math.sin((i % 4000) / 2000 * Math.PI)]);
records.push(way(9001, { natural: "water", name: "Big Lake" }, { type: "Polygon", coordinates: [lake] }, { p: [-80.4, 43.4], b: [-80.42, 43.39, -80.38, 43.41] }));
// (A river whose shape is kept apart too, its length the build's "@length".)
const river = Array.from({ length: 4001 }, (_, i) => [-80.6 + i * 0.00005, 43.44 + 0.002 * Math.sin(i / 3)]);
records.push(way(9002, { waterway: "river", name: "Long River" }, line(...river), { p: [-80.5, 43.44], b: [-80.6, 43.438, -80.4, 43.442] }));
for (let i = 0; i < 40; i++) records.push(way(9100 + i, { natural: "water" }, square(-80.55 + i * 0.004, 43.48, 0.0001 * (1 + (i * 7) % 40))));

const TILE = [-81.5625, 43.06889, -80.15625, 44.08758], BOX = "lon between -80.6 and -80.26 and lat between 43.26 and 43.49";
const PLACE = `within(geom, '${JSON.stringify(square(-80.6, 43.26, 0.3)).replace(/'/g, "''")}')`;
let build, sql;
before(async () => {
  build = await served([{ tip: 1, zoom: 8, bbox: TILE, records }], { qrank: `Entity,QRank\n${Array.from({ length: 180 }, (_, i) => `Q${i},${10 + i * i}`).join("\n")}\n` });
  sql = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
});
after(async () => { await sql?.close(); build?.close(); });
const rows = async (q, params) => (await sql.query(q, { params, budget: 100 })).rows;
// A query, and the same of the rows copied (each table's name as `x`_copy).
const COPIES = `create temp table pois_copy as select osm, name, tags, popularity, lon, lat, geom, shape from pois where ${BOX}; `;
async function same(q, { params, some = true } = {}) {
  const got = await rows(q, params), want = await rows(COPIES + q.replace(/\b(from|join|,) pois\b/g, "$1 pois_copy"), params);
  assert.deepEqual(got, want, q);
  if (some) assert.ok(got.length > 0 && got.some((r) => r.some((v) => v)), q);
  return got;
}

test("the help's tables have the engine's columns, and mark those it reads by", async () => {
  const by = { pois: ["address", "name", "names", "osm"] };
  for (const [t, read] of Object.entries(by)) {
    assert.deepEqual(HELP[t].cols.flatMap(([c]) => c.split(/,\s*/)).sort(), (await rows(`select name from pragma_table_xinfo('${t}') where hidden = 0 or name in ('shared_nodes', 'edited', 'version', 'names', 'address') order by 1`)).flat(), t);
    assert.deepEqual(HELP[t].cols.filter((c) => c[2] === "read").map((c) => c[0]).sort(), read, t);
  }
  assert.deepEqual(META.map(([c]) => c), (await rows("select name from pragma_table_info('meta')")).flat());
});

test("tag tests, however written: SQLite's rows, each feature once", async () => {
  for (const cond of [
    `(tags ->> 'amenity') = 'townhall'`, `'townhall' = tags ->> 'amenity'`, `json_extract(tags, '$.amenity') = 'townhall'`, `tags ->> 'amenity' == 'cafe'`, `tags ->> '$.amenity' = 'cafe'`,
    `tags ->> 'leisure' is not null`, `(tags ->> 'leisure') notnull`, `json_extract(tags, '$.leisure') not null`,
    `not tags ->> 'leisure' is null`, `not (tags ->> 'leisure' is null)`, `(not (tags ->> 'craft') isnull or not tags ->> 'leisure' is null)`, `not tags ->> 'leisure' is null = 0`, `not not tags ->> 'leisure' is null`,
    `tags ->> 'amenity' in ('townhall', 'library')`, `(tags ->> 'amenity' = 'townhall' or tags ->> 'amenity' = 'cafe')`,
    `(tags ->> 'craft' = 'brewery' or 'yes' = tags ->> 'microbrewery')`, `(tags ->> 'craft' in ('brewery') or json_extract(tags, '$.leisure') in ('park', 'pitch'))`,
    `(tags ->> 'amenity' = 'townhall' or tags ->> 'leisure' is not null)`, `(tags ->> 'craft' is not null or (tags ->> 'leisure') notnull or json_extract(tags, '$.microbrewery') not null)`,
    `(has_tag(tags, 'craft') or has_tag(tags, 'leisure'))`, `has_tag(tags, 'vending~cheese')`, `tag_is(tags, 'amenity=cafe')`, `(has_tag(tags, 'vending~cheese') or has_tag(tags, 'craft'))`,
    `tags ->> 'amenity' in ('townhall', 'library') and tags ->> 'leisure' in ('park', 'pitch')`,
    // (Values and keys that mean something else to the engine.)
    `tags ->> 'amenity' = '*'`, `(tags ->> 'amenity' = '*' or tags ->> 'leisure' = 'park')`, `(tags ->> 'shop' = '~x' or tags ->> 'leisure' = 'park')`, `(tags ->> 'vending' = '~cheese' or tags ->> 'leisure' = 'park')`,
    `tags ->> 'amenity' = ''`, `(tags ->> 'amenity' = '' or tags ->> 'leisure' = 'park')`, `tags ->> 'a~b' is not null`, `(tags ->> 'a~b' is not null or tags ->> 'leisure' = 'park')`, `tags ->> 'amenity' = 'it''s'`,
    // (Not a read's to answer.)
    `not (tags ->> 'leisure') notnull`, `not json_extract(tags, '$.leisure') = 'park'`, `not tags ->> 'amenity' in ('townhall', 'cafe')`, `(tags ->> 'amenity' = 'townhall' or tags ->> 'leisure' is null)`, `(tags ->> 'amenity' = 'cafe') is not true`, `tags ->> 'amenity' like 'c%'`,
  ]) {
    await same(`select osm from pois where ${cond} and ${BOX} order by osm`);
    await same(`select count(*) from pois where ${cond} and ${BOX}`);
  }
  await same(`select osm, tags ->> 'leisure' is not null, 'park' = tags ->> 'leisure', tags ->> 'amenity' in ('townhall', 'cafe') from pois where ${BOX} order by osm`);
  await same(`with t as (select osm, tags from pois where ${BOX}) select osm from t where tags ->> 'amenity' in ('townhall', 'cafe') order by osm`);
});

test("a count for each value of a tag: SQLite's, its rows counted here or there (#1198)", async () => {
  for (const [what, by] of [
    ["tags ->> 'amenity', count(*)", "1 order by 1"], ["tags ->> 'leisure' l, count(1) n", "l having count(*) > 1 order by n desc, l limit 3"],
    ["coalesce(tags ->> 'craft', 'none') c, count(*) * 2", "c order by c"], ["count(*)", "tags ->> 'amenity', tags ->> 'leisure' order by 1"],
    // (A row's own, too.)
    ["tags ->> 'amenity', count(*), max(lat)", "1 order by 1"], ["tags ->> 'amenity', count(*), count(name)", "1 order by 1"],
  ]) {
    for (const cond of [BOX, `${BOX} and tags ->> 'amenity' is not null`, `${BOX} and tags ->> 'leisure' is null`, `${BOX} and length(name) > 4`, `${BOX} and lat <> 0`, `${BOX} and tags ->> 'amenity' in ('townhall', 'cafe')`]) {
      await same(`select ${what} from pois where ${cond} group by ${by}`);
    }
  }
});

test("within so many metres of something fixed, however it's said: SQLite's rows, read by a circle (#1452)", async () => {
  const [[at]] = await rows("select geom from pois where osm = (select min(osm) from pois where " + BOX + " and tags ->> 'amenity' is not null)");
  for (const m of [0, 60, 900, 50000]) for (const [from, y] of [["pois p", `'${at}'`], ["pois p, c", "c.g"], ["pois p", "(select g from c)"], ["pois p", `around('${at}', 50)`]]) {
    for (const on of [`dwithin(p.geom, ${y}, ${m})`, `dwithin(${y}, p.geom, ${m})`, `distance(p.geom, ${y}) < ${m}`]) {
      const q = `with c as (select '${at}' as g) select p.osm from ${from} where p.tags ->> 'amenity' is not null and ${on} order by 1`;
      assert.deepEqual(await rows(q), await rows(q.replace(on, `+(${on})`)), q);
    }
  }
});

test("shapes within so many metres of a point or a shape: SQLite's rows, read by a circle (#1453)", async () => {
  const [[at]] = await rows("select geom from pois where osm = (select min(osm) from pois where " + BOX + " and tags ->> 'amenity' is not null)");
  let some = 0;
  for (const m of [0, 60, 900, 50000]) for (const on of [`dwithin(p.shape, '${at}', ${m})`, `distance('${at}', p.shape) < ${m}`, `dwithin(p.shape, b.geom, ${m})`, `dwithin(b.shape, p.shape, ${m})`]) {
    const q = `select p.osm from pois p where p.lat between -90 and 90 and ${on.includes("b.") ? `exists (select 1 from pois b where b.tags ->> 'amenity' = 'townhall' and ${on})` : on} order by 1`;
    const got = await rows(q);
    assert.deepEqual(got, await rows(q.replace(on, `+(${on})`)), q);
    some += got.length;
  }
  assert.ok(some > 0);
  // (A line of 20 degrees, told by the latitude halfway: what's 102 m off is 86, so the circle's wider.)
  const l = JSON.stringify({ type: "LineString", coordinates: [[10, 40], [10, 60]] }), p = JSON.stringify({ type: "Point", coordinates: [10.0012, 40] });
  assert.deepEqual(await rows(`select dwithin('${l}', '${p}', 100), intersects('${l}', around('${p}', 100 * 2 + 1)), intersects('${l}', around('${p}', 101))`), [[1, 1, 0]]);
});

test("a join by distance: SQLite's pairs, read by a circle or in a place (#1211); within() of a shape is an error (#1212)", async () => {
  const of = (t) => `${t}.lon between -180 and 180 and ${t}.lat between -90 and 90 and ${t}.tags ->> 'amenity' is not null`;
  for (const m of [0, 60, 900, 50000]) {
    await same(`select a.osm, b.osm from pois a join pois b on dwithin(a.geom, b.geom, ${m}) where ${of("a")} and ${of("b")} order by 1, 2`);
    await same(`select a.osm, b.osm from pois a, pois b where ${of("a")} and ${of("b")} and ${PLACE.replace("geom", "a.geom")} and ${PLACE.replace("geom", "b.geom")} and dwithin(b.geom, a.geom, ${m}) order by 1, 2`);
    await same(`select a.osm from pois a where ${of("a")} and not exists (select 1 from pois b where ${of("b")} and b.osm <> a.osm and dwithin(a.geom, b.geom, ${m})) order by 1`, { some: m < 900 });
  }
  // (By distance(), either way round, the same; a text is over any number, so every pair, #1394.)
  for (const m of [0, 60, 900, 50000, 30000000]) for (const on of [`distance(a.geom, b.geom) < ${m}`, `distance(a.geom, b.geom) <= ${m}`, `${m} > distance(b.geom, a.geom)`, `${m} >= distance(a.geom, b.shape)`]) {
    await same(`select a.osm, b.osm from pois a join pois b on ${on} where ${of("a")} and ${of("b")} order by 1, 2`, { some: m > 0 });
  }
  for (const m of [60, -5, null, "60"]) await same(`select a.osm, b.osm from pois a join pois b on distance(a.geom, b.geom) < :m where ${of("a")} and ${of("b")} order by 1, 2`, { params: { m }, some: m > 0 });
  // (The first of those near each, in an order, with and without a place.)
  for (const by of ["b.popularity desc", "area(b.shape) desc", "area(b.shape)"]) for (const place of ["", ` and ${PLACE.replace("geom", "b.geom")}`]) {
    await same(`select a.osm, (select ${by.split(" ")[0]} from pois b where ${of("b")}${place} and dwithin(a.geom, b.geom, 5000) order by ${by} limit 1) from pois a where ${of("a")} order by 1`);
  }
  await assert.rejects(rows(`select count(*) from pois where ${PLACE.replace("geom", "shape")} and ${BOX}`), /within\(geom, .*intersects\(shape, /);
});

test("errors say what to write (#1214)", async () => {
  for (const [q, said] of [
    ["select 1 from pois where amenity = 'cafe'", "no such column: amenity. A tag is written tags->>'amenity'"],
    ["select 1 from pois p where p.amenty = 'cafe'", "no such column: p.amenty. Did you mean p.tags->>'amenity'?"],
    ["select popularty from pois", "no such column: popularty. Did you mean popularity?"],
    ["select amenity from crossings", "no such column: amenity"],
    // (Of no table there, though its column may be right.)
    ["select 1 from pois ss, pois other where ss.osm = 'n1' and within(ss.geom, others.shape)", "no such column: others.shape. No table here is called others. Did you mean other.shape?"],
    ["select pois.osm from pois p", "no such column: pois.osm. No table here is called pois. Did you mean p.osm?"],
    ["select x.osm from pois a join pois b on a.osm = b.osm", "no such column: x.osm. No table here is called x: there's a and b"],
    ["select (select max(q.osm) from crossings n) from pois p", "no such column: q.osm. No table here is called q: there's n and p"],
    ["select n.shape from pois p, crossings n", "no such column: n.shape. Did you mean p.shape?"],
    ["with r as (select osm from pois) select r.shape from r", "no such column: r.shape"],
    ["with r as (select osm from pois) select shape from r", "no such column: shape"],
    ["select 1 from poi", "no such table: poi. Did you mean pois?"],
    ["select st_area(shape) from pois", "no such function: st_area. Did you mean area(shape)?"],
    ["select within(geom) from pois", "wrong number of arguments to function within(). It's within(geom, place)"],
  ]) await assert.rejects(rows(q), (e) => { assert.equal(e.message, said); return true; });
});

test("counts of names and of a tag's values, and distinct ones: as SQLite's of each row (#1218)", async () => {
  for (const q of [
    `select name, count(*) from pois where ${BOX} group by name order by 1`,
    `select tags ->> 'amenity', count(*), count(name), count(distinct tags ->> 'name') from pois where ${BOX} group by 1 order by 1`,
    `select count(*), count(name), count(distinct tags ->> 'amenity'), min(name), max(tags ->> 'highway') from pois where ${BOX}`,
    `select distinct tags ->> 'amenity', name from pois where ${BOX} order by 1, 2`,
    `select count(name), count(distinct name) from pois where ${BOX} and lat < 0`,
    `select tags ->> 'amenity' a, count(distinct name) n, count(distinct tags ->> 'cuisine') from pois where ${BOX} group by 1 having count(distinct name) > 1 order by n desc, a`,
    `select count(distinct name), count(distinct lower(name)), count(distinct tags ->> 'no such') from pois where ${BOX}`,
  ]) await same(q, { some: !q.includes("lat < 0") });
});

test("a parameter as a tag's value; null: none; a number: an error (#1392)", async () => {
  const q = `select osm from pois where tags ->> 'amenity' = :v and ${BOX} order by osm`;
  await same(q, { params: { v: "library" } });
  assert.deepEqual(await same(q, { params: { v: null }, some: false }), []);
  await assert.rejects(sql.query(q, { params: { v: 5 } }), /is text\. To compare against a number, use/);
});

test("tag tests with no box: anywhere, as in a box of it all", async () => {
  for (const cond of [`tags ->> 'amenity' = 'cafe'`, `(tags ->> 'amenity' = 'townhall' or tags ->> 'amenity' = 'cafe')`, `(tags ->> 'craft' is not null or tags ->> 'microbrewery' is not null)`, `has_tag(tags, 'vending~cheese')`, `tags ->> 'microbrewery' = 'yes'`]) {
    const got = await rows(`select osm from pois where ${cond} order by osm`);
    assert.deepEqual(got, await rows(`${COPIES}select osm from pois_copy where ${cond} order by osm`), cond);
    assert.ok(got.length > 0, cond);
  }
  // (And with no tag either: all there is.)
  const world = "lon between -180 and 180";
  assert.deepEqual(await rows("select osm from pois order by osm"), await rows(`select osm from pois where ${world} order by osm`));
  assert.deepEqual(await rows("select count(*) from pois"), await rows(`select count(*) from pois where ${world}`));
});

test("one place or another: each row once", async () => {
  const west = "(lon between -80.6 and -80.4995 and lat between 43.26 and 43.49)", east = "(lon between -80.5005 and -80.26 and lat between 43.26 and 43.49)";
  for (const cond of [`tags ->> 'highway' = 'footway'`, `has_tag(tags, 'railway')`, `tags ->> 'highway' in ('footway', 'primary')`, `(tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform')`]) {
    await same(`select count(*) from pois where ${cond} and (${west} or ${east})`);
    await same(`select tags, lon, lat from pois where ${cond} and (${west} or ${east}) order by 1, 2, 3`);
  }
});

test("names: is not null, <>, = and in, as SQLite's", async () => {
  const W = `tags ->> 'amenity' is not null and ${BOX}`;
  for (const q of [
    `select osm, name from pois where ${W} and name is not null order by osm`, `select osm from pois where ${W} and name <> '' order by osm`, `select osm from pois where ${W} and name <> 'Mud Lake' order by osm`,
    `select count(*), count(name) from pois where ${W} and name is not null and name <> 'Mud Lake'`, `select count(*) from pois where ${W} and name is null`, `select osm from pois where ${W} and name in ('Mud Lake', 'Lake 10') order by osm`,
  ]) await same(q);
  assert.deepEqual(await rows(`select osm from pois where ${W} and name <> null`), []);
  assert.equal((await rows(`select name from pois where ${W} and name is not null limit 5`)).filter(([n]) => n).length, 5);
});

test("joins: as SQLite's, whatever the inner table's asked by", async () => {
  const A = "a.lon between -80.6 and -80.26 and a.lat between 43.26 and 43.49", B = A.replaceAll("a.l", "b.l");
  for (const q of [
    `select a.osm, count(*) from pois a join pois b on (b.tags ->> 'craft' = 'brewery' or b.tags ->> 'microbrewery' = 'yes') and ${B} where a.tags ->> 'amenity' in ('townhall', 'library') and ${A} group by a.osm order by a.osm`,
    `select a.osm, b.osm from pois a join pois b on b.tags ->> 'amenity' = a.tags ->> 'amenity' and b.osm <> a.osm and ${B} where a.tags ->> 'craft' = 'brewery' and ${A} order by 1, 2`,
    `select a.osm, count(*) from pois a join pois b on b.tags ->> 'amenity' is not null and ${B} and b.name <> a.name where a.tags ->> 'amenity' is not null and ${A} and a.name is not null group by a.osm order by a.osm`,
    `select a.osm, b.osm from pois a join pois b on b.tags ->> 'leisure' = 'park' and b.lon between a.lon - 0.01 and a.lon + 0.01 and b.lat between a.lat - 0.01 and a.lat + 0.01 where a.tags ->> 'amenity' = 'townhall' and ${A} order by 1, 2`,
    `select a.osm, b.osm from pois a left join pois b on b.osm = a.osm and b.tags ->> 'leisure' is not null and ${B} where a.tags ->> 'amenity' = 'cafe' and ${A} order by 1, 2`,
    `select a.osm, count(*) from pois a join pois b on b.osm <> a.osm and (b.tags ->> 'highway' = 'footway' or b.tags ->> 'railway' = 'platform') and ${B} where a.tags ->> 'highway' = 'primary' and ${A} group by a.osm`,
  ]) await same(q);
});

test("most popular first: as every row sorted", async () => {
  for (const cond of [`tags ->> 'natural' = 'water'`, `tags ->> 'amenity' in ('cafe', 'library')`, `(tags ->> 'amenity' = 'townhall' or tags ->> 'leisure' = 'park')`, `tags ->> 'leisure' is not null`]) for (const n of [3, 25]) {
    const q = (from) => `select popularity from ${from} where ${cond} order by popularity desc limit ${n}`;
    assert.deepEqual(await rows(q("pois")), await rows(COPIES + q("pois_copy")), cond);
    await same(`select popularity from pois where ${cond} and ${BOX} order by popularity desc limit ${n}`, { some: false });
  }
});

test("a row's columns, a nearest's the same and its distance; no size_m2, but names' (#1208)", async () => {
  const near = `nearest('natural=water', (select geom from pois where osm = 'w9001'), 1, 50)`;
  const [p, n] = await Promise.all(["pois where osm = 'w9001'", near].map((t) => sql.query(`select * from ${t}`)));
  assert.deepEqual(p.columns, ["name", "osm", "tags", "popularity", "lon", "lat", "geom", "shape", "members", "parents"]);
  assert.deepEqual(n.columns, [...p.columns, "distance"]);
  assert.deepEqual(n.rows, [[...p.rows[0], 0]]);
  // (Its last edit and version, by name: #1376.)
  const [pe, ne] = await Promise.all(["pois where osm = 'w9001'", near].map((t) => sql.query(`select *, edited, version from ${t}`)));
  assert.deepEqual(pe.columns, [...p.columns, "edited", "version"]);
  assert.deepEqual(ne.rows, [[...p.rows[0], 0, ...pe.rows[0].slice(-2)]]);
  const of = "area(shape), osm, lon, popularity, shape, parents";
  const [row] = await rows(`select ${of} from pois where osm = 'w9001'`);
  assert.ok(row[0] > 1e6);
  assert.deepEqual(await rows(`select ${of} from ${near}`), [row]);
  assert.deepEqual(await rows(`select area(n.shape) from pois p join ${near.replace(/\(select.*?\)/, "p.geom")} n where p.osm = 'w9001'`), [[row[0]]]);
  for (const q of ["select size_m2 from pois where osm = 'w9001'", `select size_m2 from ${near}`, `select tags ->> 'natural', sum(size_m2) from pois where ${BOX} group by 1`]) await assert.rejects(rows(q), /no such column: size_m2/);
});

// (Of a huge shape the build's own, in whole m², #1208.)
test("biggest first by area(shape): as each shape measured and sorted; a line's is 0, not its box's", async () => {
  const near = (a, b, q) => {
    assert.equal(a.length, b.length, q);
    a.forEach((r, i) => assert.ok(r[0] === b[i][0] || Math.abs(r[0] - b[i][0]) <= 1 + b[i][0] * 1e-6, `${q}: ${r[0]}, not ${b[i][0]}`));
  };
  for (const cond of [`tags ->> 'natural' = 'water'`, `tags ->> 'amenity' in ('cafe', 'library')`, `tags ->> 'leisure' is not null`, `tags ->> 'highway' is not null`]) for (const n of [3, 25]) {
    const q = (from, end) => `select area(shape) a from ${from} where ${cond} and ${BOX} ${end}`;
    for (const end of [`order by area(shape) desc limit ${n}`, `order by a desc limit ${n}`, `and area(shape) > 500 order by a desc limit ${n}`, "order by a"]) near(await rows(q("pois", end)), await rows(COPIES + q("pois_copy", end)), q("pois", end));
  }
  assert.deepEqual(await rows("select osm from pois where tags ->> 'natural' = 'water' order by area(shape) desc limit 1"), [["w9001"]]);
  const [[n, area]] = await rows(`select count(*), max(area(shape)) from pois where tags ->> 'highway' = 'primary' and json_extract(shape, '$.type') = 'LineString' and ${BOX}`);
  assert.ok(n > 0 && area === 0, `${n}, ${area}`);
});

// (Of a huge line the build's own, #1221: in whole metres, of its points before the tiles' grid
// moves each a little, so not quite its shape's. Any other's is its shape's; an area's, round its edge.)
test("line_length(shape): filtered and sorted by, as each shape measured; a huge line's not read", async () => {
  const real = Math.round(lineLength(river));
  const near = (a, b, q) => {
    assert.equal(a.length, b.length, q);
    a.forEach((r, i) => assert.ok(r[0] === b[i][0] || r[0] === real && Math.abs(b[i][0] / real - 1) < 1e-4, `${q}: ${r[0]}, not ${b[i][0]}`));
  };
  for (const cond of [`tags ->> 'waterway' is not null`, `tags ->> 'highway' is not null`, `tags ->> 'natural' = 'water'`, `tags ->> 'leisure' = 'park'`]) {
    const q = (from, end) => `select line_length(shape) m from ${from} where ${cond} and ${BOX} ${end}`;
    for (const end of ["order by line_length(shape) desc limit 3", "order by m desc limit 25", "and line_length(shape) > 200 order by m desc", "order by m"]) near(await rows(q("pois", end)), await rows(COPIES + q("pois_copy", end)), q("pois", end));
  }
  assert.deepEqual(await rows("select line_length(shape) from pois where osm = 'w9002'"), [[real]]);
  assert.deepEqual(await rows("select line_length(n.shape) from nearest('waterway=river', (select geom from pois where osm = 'w9002'), 1, 50) n"), [[real]]);
  assert.deepEqual(await rows("select line_length(shape) from pois where osm = 'n2'"), [[0]]);
  // Its shape is still to be read after its length is told; and once read, is kept.
  const own = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
  try {
    const bytes = async (what) => (await own.query(`select ${what} from pois where osm = 'w9002'`)).bytes;
    const read = [await bytes("line_length(shape)"), await bytes("length(shape)"), await bytes("length(shape)")];
    assert.ok(read[1] > 1000 && read[2] === 0, `${read}`);
  } finally { await own.close(); }
});

test("a row's point, size, popularity and shape", async () => {
  const one = async (osm, what) => (await rows(`select ${what} from pois where osm = '${osm}'`))[0];
  const near = (a, b, e) => assert.ok(Math.abs(a - b) <= e, `${a}, not ${b}`);
  // In its shape, not its box's middle (#582).
  const [x, y] = await one("w2001", "lon, lat"), [lx, ly] = labelPoint(L);
  near(x, lx, 1e-4); near(y, ly, 1e-4);
  // A relation's own, whatever box it's read in, its shape with it or not.
  for (const what of ["lon, lat", "lon, lat, shape"]) for (const at of [`osm = 'r7'`, `tags ->> 'route' = 'bus' and ${BOX}`]) {
    const [rx, ry] = (await rows(`select ${what} from pois where ${at}`))[0];
    near(rx, -80.35, 1e-5); near(ry, 43.47, 1e-5);
  }
  assert.deepEqual(await one("r7", "shape"), [null]);
  // Its area, a huge one's the same before its shape is read as after; a node's, 0.
  const [area] = await one("w9001", "area(shape)"), real = geometryArea({ type: "Polygon", coordinates: [lake] });
  assert.ok(Math.abs(area - real) / real < 1e-3, `${area}, ${real}`);
  assert.equal(JSON.parse((await one("w9001", "shape"))[0]).coordinates[0].length, 4001);
  assert.deepEqual(await one("w9001", "area(shape)"), [area]);
  assert.deepEqual(await one("n2", "area(shape), shape"), [0, (await one("n2", "geom"))[0]]);
  // Popularity: its wikidata's rank, 10 · log10 of its views; none, 0. (Not in its tags.)
  const all = await rows(`select tags ->> 'wikidata', popularity, tags from pois where tags ->> 'amenity' is not null and ${BOX}`);
  assert.ok(all.some(([q]) => q) && all.every(([q, p]) => p === (q ? Math.round(10 * Math.log10(10 + q.slice(1) ** 2)) : 0)), JSON.stringify(all.slice(0, 9)));
  assert.ok(all.every(([, , t]) => !t.includes('"@')));
});

test("members and parents, both ways", async () => {
  const members = JSON.parse((await rows("select members from pois where osm = 'r7'"))[0][0]);
  assert.deepEqual([members.length, members[0]], [10, { osm: "w3001", role: "start" }]);
  assert.deepEqual(await rows("select m.osm from pois r, json_each(r.members) j, pois m where r.osm = 'r7' and m.osm = j.value ->> 'osm' order by 1"), Array.from({ length: 10 }, (_, i) => [`w${3001 + i}`]).sort());
});

test("tile: where a row was read from, its tile as zoom/column/row; not in a select * (#1461)", async () => {
  const tiles = [{ tip: 1, zoom: 8, bbox: TILE, records: [node(1, { amenity: "cafe" }, -80.495, 43.4), node(2, { shop: "bakery" }, -80.49, 43.41)] }];
  const b = await served(tiles), q = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    const got = (await q.query("select osm, tile from pois where lat > 0 order by 1")).rows;
    assert.deepEqual(got.map((r) => r[0]), ["n1", "n2"]);
    assert.match(got[0][1], /^8\/\d+\/\d+$/);
    assert.equal(got[1][1], got[0][1]);
    assert.deepEqual((await q.query("select tile, count(*) from pois where lat > 0 group by tile")).rows, [[got[0][1], 2]]);
    assert.deepEqual((await q.query("select osm from pois where lat > 0 and tile = :t order by 1", { params: { t: got[0][1] } })).rows, [["n1"], ["n2"]]);
    assert.ok(!(await q.query("select * from pois where osm = 'n1'")).columns.includes("tile"));
  } finally { await q.close(); b.close(); }
});

test("shared_nodes: those another feature has too, the same point in each; not in a select * (#1283)", async () => {
  const all = [
    way(1, { highway: "residential" }, line([-80.5, 43.4], [-80.5, 43.401], [-80.5, 43.402], [-80.501, 43.403])),
    way(2, { highway: "service" }, line([-80.5, 43.401], [-80.499, 43.4012])),
    way(3, { landuse: "grass" }, { type: "Polygon", coordinates: [[[-80.5, 43.402], [-80.501, 43.403], [-80.5012, 43.4025], [-80.5, 43.402]]] }),
    // (A closed way's first is its last: not another feature's.)
    way(4, { leisure: "park" }, { type: "Polygon", coordinates: [[[-80.49, 43.4], [-80.491, 43.403], [-80.4912, 43.4025], [-80.49, 43.4]]] }),
    node(5, { highway: "stop" }, -80.499, 43.4012), node(6, { amenity: "cafe" }, -80.495, 43.4),
    // (More than a byte of them, every third a node of its own too; and all of them.)
    way(7, { highway: "track" }, line(...Array.from({ length: 30 }, (_, i) => [-80.48 + i * 0.001, 43.41]))),
    ...Array.from({ length: 10 }, (_, i) => node(100 + i, { barrier: "gate" }, -80.48 + i * 0.003, 43.41)),
    way(8, { barrier: "fence" }, line([-80.48, 43.41], [-80.477, 43.41])),
  ];
  const tiles = [{ tip: 1, zoom: 8, bbox: TILE, records: all }];
  const b = await served(tiles), q = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    const got = Object.fromEntries((await q.query("select osm, shared_nodes from pois where lat > 0")).rows.map(([o, n]) => [o, JSON.parse(n).map((p) => p.map((v) => +v.toFixed(4)).join())]));
    const third = Array.from({ length: 10 }, (_, i) => `${+(-80.48 + i * 0.003).toFixed(4)},43.41`);
    assert.deepEqual(got.w1.toSorted(), ["-80.5,43.401", "-80.5,43.402", "-80.501,43.403"].toSorted());
    assert.deepEqual(got.w2, ["-80.5,43.401", "-80.499,43.4012"]);
    assert.deepEqual(got.w3.toSorted(), ["-80.5,43.402", "-80.501,43.403"].toSorted());
    assert.deepEqual([got.w4, got.n5, got.n6, got.w7, got.w8, got.n103], [[], ["-80.499,43.4012"], [], third, third.slice(0, 2), [third[3]]]);
    // (Joined as they're written, and a nearest's.)
    const pairs = await q.query("with s as materialized (select osm, p.value as node from pois, json_each(shared_nodes) p where lat > 43.4 and lat < 43.405) select a.osm, b.osm from s a join s b on a.node = b.node and a.osm < b.osm order by 1, 2");
    assert.deepEqual([...new Set(pairs.rows.map(String))], ["n5,w2", "w1,w2", "w1,w3"]);
    assert.deepEqual((await q.query("select shared_nodes from nearest('highway=stop', (select geom from pois where osm = 'n5'), 1, 50)")).rows, (await q.query("select shared_nodes from pois where osm = 'n5'")).rows);
    assert.ok(!(await q.query("select * from pois where osm = 'w1'")).columns.includes("shared_nodes"));
    // shared_node_count (#1351): as the nodes themselves say, of every pair, whichever way it's asked.
    const n = (x, y) => got[x].filter((p) => got[y].includes(p)).length, ids = Object.keys(got).sort();
    const want = ids.flatMap((x) => ids.filter((y) => x !== y && n(x, y)).map((y) => `${x},${y},${n(x, y)}`));
    const ask = async (sql) => (await q.query(sql)).rows.map(String).sort(), of = "select a.osm, b.osm, shared_node_count(a.osm, b.osm) from pois a join pois b on";
    assert.equal(want.length, 32);
    for (const on of ["shared_node_count(a.osm, b.osm)", "shared_node_count(b.osm, a.osm) > 0"]) assert.deepEqual(await ask(`${of} ${on} where a.lat > 0`), want.toSorted(), on);
    assert.deepEqual(await ask(`${of} shared_node_count(a.osm, b.osm) >= 2 where a.lat > 0`), want.filter((w) => !w.endsWith(",1")).sort());
    assert.deepEqual(await ask("select osm from pois where shared_node_count(osm, 'w1')"), ["n5", "w2", "w3"].filter((o) => n(o, "w1")));
    assert.deepEqual(await ask("select osm from pois where shared_node_count('w7', osm) and tags ->> 'barrier' = 'gate' and lon < -80.47"), ["n100", "n101", "n102", "n103"]);
    assert.deepEqual(await ask("select a.osm from pois a where a.lat > 0 and a.osm like 'w%' and not exists (select 1 from pois b where shared_node_count(a.osm, b.osm))"), ["w4"]);
    assert.deepEqual((await q.query("select shared_node_count('w1', 'w1'), shared_node_count('w1', 'w4'), shared_node_count('w1', 'w99'), shared_node_count('w1', null)")).rows, [[0, 0, null, null]]);
    await assert.rejects(q.query("select osm from pois where shared_node_count(osm, 'King Street')"), /isn't an OSM id/);
  } finally { await q.close(); b.close(); }
});

test("nearest: the nearest of them all, none past its metres", async () => {
  const at = `'{"type":"Point","coordinates":[-80.48,43.41]}'`;
  for (const [k, max] of [[1, 2000], [5, 2000], [40, 6000], [3, 100]]) {
    const got = await rows(`select osm, distance from nearest('amenity=cafe', ${at}, ${k}, ${max}) order by distance, osm`);
    assert.deepEqual(got.map((r) => r[1]), (await rows(`${COPIES}select distance(geom, ${at}) d from pois_copy where tags ->> 'amenity' = 'cafe' and d <= ${max} order by d limit ${k}`)).map((r) => r[0]), `${k} in ${max} m`);
  }
  // (One sparse, a long way off.)
  assert.deepEqual(await rows(`select osm from nearest('leisure=garden', ${at}, 1, 100000)`), [["w2001"]]);
});

test("intersects: what crosses a place, wherever its point is", async () => {
  const small = JSON.stringify(square(-80.52, 43.465, 0.022));
  assert.deepEqual(await rows(`select osm from pois where tags ->> 'route' = 'tram' and intersects(shape, '${small}')`), [["r8"]]);
  assert.deepEqual(await rows(`select osm from pois where tags ->> 'route' = 'tram' and within(geom, '${small}')`), []);
  const q = (from, how) => `select osm from ${from} where tags ->> 'highway' is not null and ${how} order by osm`;
  assert.deepEqual(await rows(q("pois", `intersects(shape, '${small}')`)), await rows(COPIES + q("pois_copy", `intersects(shape, '${small}')`)));
  assert.ok((await same(`select osm from pois where ${PLACE} and tags ->> 'highway' is not null order by osm`)).length);
});

test("a query's errors, and more than one that gives rows", async () => {
  await assert.rejects(rows("select nope from pois where tags ->> 'amenity' = 'cafe'"), /no such column: nope/);
  await assert.rejects(rows("select 1; values (2)"), /one query at a time: this has 2/);
  // (Not a ; in a string, a quoted name or a comment.)
  for (const [q, want] of [["select 1;", 1], ["select 'a; select b' as x", "a; select b"], [`select 1 as "x; select"`, 1], ["select 1 -- ; select 2\n", 1], ["select 1 /* ; select 2 */", 1], ["create temp table x as select 3 as a; select * from x", 3]]) assert.deepEqual(await rows(q), [[want]], q);
});

test("what's been read is kept: asked again, nothing's downloaded", async () => {
  const q = `select osm, shape from pois where tags ->> 'natural' = 'water' and ${BOX} order by osm`, first = await rows(q), n = build.asked.length;
  assert.deepEqual(await rows(q), first);
  assert.equal(build.asked.length, n);
});

test("geometry: lengths, areas, distances, and what's made of shapes", async () => {
  const j = (g) => `'${JSON.stringify(g)}'`, pt = (x, y) => ({ type: "Point", coordinates: [x, y] });
  const sq = square(0, 0, 0.01), holed = { type: "Polygon", coordinates: [sq.coordinates[0], square(0.004, 0.004, 0.002).coordinates[0]] };
  const beside = line([0.02, 0], [0.02, 0.01]), through = line([-0.01, 0.005], [0.03, 0.005]);
  const one = async (e) => (await rows(`select ${e}`))[0][0];
  const near = async (e, want, off) => { const got = await one(e); assert.ok(Math.abs(got - want) <= off, `${e}: ${got}, not ${want}`); };
  const M = 111195; // (metres a degree, at the equator)
  await near(`line_length(${j(beside)})`, 0.01 * M, 1);
  await near(`line_length(${j(sq)})`, 0.04 * M, 4);
  await near(`area(${j(sq)})`, (0.01 * M) ** 2, 2000);
  await near(`area(${j(holed)})`, 0.96 * (0.01 * M) ** 2, 2000);
  await near(`distance(${j(pt(0.025, 0.005))}, ${j(beside)})`, 556, 1);
  await near(`distance(${j(pt(0.02, 0.012))}, ${j(beside)})`, 222, 1.5);
  await near(`distance(${j(sq)}, ${j(beside)})`, 1112, 2);
  await near(`distance(${j(holed)}, ${j(pt(0.005, 0.005))})`, 111, 1);
  for (const [e, want] of [
    [`distance(${j(sq)}, ${j(pt(0.005, 0.005))})`, 0], [`distance(${j(sq)}, ${j(through)})`, 0],
    [`dwithin(${j(pt(0.025, 0.005))}, ${j(beside)}, 600)`, 1], [`dwithin(${j(pt(0.025, 0.005))}, ${j(beside)}, 500)`, 0], [`dwithin(${j(sq)}, ${j(through)}, 0)`, 1],
    [`intersects(${j(sq)}, ${j(through)})`, 1], [`intersects(${j(sq)}, ${j(beside)})`, 0], [`intersects(${j(sq)}, ${j(line([0.01, 0], [0.02, 0]))})`, 1],
    [`intersects(${j(holed)}, ${j(square(0.0045, 0.0045, 0.001))})`, 0], [`intersects(${j(holed)}, ${j(square(0.001, 0.001, 0.001))})`, 1],
    [`hull(null)`, null], [`line_length(${j(pt(0, 0))})`, 0],
    [`osm_summary('{"building":"public","amenity":"townhall","name":"x"}')`, "amenity=townhall"], [`osm_summary('{"name":"x"}')`, null],
    [`has_tag('{"vending":"milk; cheese"}', 'vending~cheese')`, 1], [`has_tag('{"vending":"cheesecake"}', 'vending~cheese')`, 0], [`tag_is('{"a":"b"}', 'a=b')`, 1],
  ]) assert.equal(await one(e), want, e);
  const shape = async (e) => JSON.parse(await one(e));
  assert.deepEqual(await shape(`centroid(${j(sq)})`), pt(0.005, 0.005));
  assert.deepEqual(await shape(`hull(${j(sq)})`), sq);
  const values = (...gs) => `(select collect(column1) from (values ${gs.map((g) => `(${j(g)})`).join(", ")}))`;
  assert.deepEqual(await shape(`hull(${values(pt(0, 0), pt(2, 0), pt(1, 1), pt(2, 2), pt(0, 2))})`), square(0, 0, 2));
  assert.deepEqual(await shape(values(beside, through)), { type: "MultiLineString", coordinates: [beside.coordinates, through.coordinates] });
  assert.deepEqual(await shape(values(beside, pt(1, 1))), { type: "GeometryCollection", geometries: [beside, pt(1, 1)] });
  // simplify: no corner further off than asked; an area never gone, a hole or a part too small for it is.
  const bent = line([0, 0], [0.005, 0.0001], [0.01, 0]); // (11 m)
  assert.deepEqual(await shape(`simplify(${j(bent)}, 10)`), bent);
  assert.deepEqual(await shape(`simplify(${j(bent)}, 12)`), line([0, 0], [0.01, 0]));
  assert.deepEqual(await shape(`simplify(${j(holed)}, 100)`), holed);
  assert.deepEqual(await shape(`simplify(${j(holed)}, 230)`), sq);
  assert.equal((await shape(`simplify(${j(sq)}, 1e6)`)).coordinates[0].length, 4);
  const parts = { type: "MultiPolygon", coordinates: [square(1, 1, 0.001).coordinates, sq.coordinates] };
  assert.deepEqual(await shape(`simplify(${j(parts)}, 200)`), { type: "MultiPolygon", coordinates: [sq.coordinates] });
  assert.deepEqual(await shape(`simplify(${j({ type: "GeometryCollection", geometries: [bent, pt(1, 1)] })}, 12)`), { type: "GeometryCollection", geometries: [line([0, 0], [0.01, 0]), pt(1, 1)] });
  assert.deepEqual(await shape(`simplify(${j(pt(1, 1))}, 1e6)`), pt(1, 1));
  assert.deepEqual(await rows("select simplify(null, 5), simplify('x', 5), simplify(around('{\"type\":\"Point\",\"coordinates\":[0,0]}', 5), 9) = around('{\"type\":\"Point\",\"coordinates\":[0,0]}', 5)"), [[null, null, 1]]);
  // (Of pois' own shape, however it's come by: the same.)
  const R = `tags ->> 'natural' = 'water' and ${BOX}`;
  assert.deepEqual(await rows(`select osm, simplify(shape, 20) from pois where ${R} order by osm`), await rows(`with x as (select osm, shape from pois where ${R}) select osm, simplify(shape, 20) from x order by osm`));
  // A circle's outline: 64 sides, just inside within().
  const c = await shape(`outline(around(${j(pt(-80.5, 43.45))}, 500))`);
  assert.deepEqual([c.type, c.coordinates[0].length], ["Polygon", 65]);
});

// The name index: pois by name, and by each of their names' words (match, #1331), by their
// addresses' words (the town the build finds them in too), crossings either way round.
// A name match's count, from the word index's lists and its check list's flags (#1405): those
// whose word is of another name only, or who have no name tag, aren't; a list name's are; the
// same as their rows'.
test("name match counts: a word of another name, no name tag, a list name", async () => {
  const town = [
    node(1, { amenity: "cafe", name: "Lake Café", alt_name: "Old Mill" }, -80.5, 43.45), node(2, { amenity: "bar", name: "The Mill" }, -80.49, 43.45),
    node(3, { amenity: "cafe", brand: "Mill Coffee" }, -80.48, 43.45), node(4, { amenity: "cafe", name: "Hill Café;Mill Café" }, -80.47, 43.45),
    node(5, { amenity: "cafe", name: "Mill Lake", alt_name: "Lake Mill Pond" }, -80.46, 43.45),
  ];
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  // (Each in an engine of its own: what one read, the next has.)
  const fresh = async (q) => { const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 }); try { return await e.query(q); } finally { await e.close(); } };
  try {
    for (const [q, want] of [["name match 'mill'", 3], ["names match 'mill'", 5], ["name match 'mill café'", 1], ["name match 'hill mill'", 0], ["names match 'mill coffee'", 1], ["name match 'coffee'", 0], ["name match 'pond'", 0], ["names match 'lake mill'", 1], ["name match 'mil*'", 3]]) {
      const count = await fresh(`select count(*) from pois where ${q}`), rows = await fresh(`select count(*) from (select osm from pois where ${q} limit 100)`);
      assert.deepEqual([count.rows, rows.rows], [[[want]], [[want]]], q);
      // (Of one word, or a name tag's words: by the lists alone, no block of a row read.)
      if (!/lake mill|mill café|hill mill/.test(q)) assert.ok(count.bytes < rows.bytes, `${q}: ${count.bytes} bytes, its rows ${rows.bytes}`);
    }
  } finally { b.close(); }
});

// A word after an apostrophe is a word too (#1438), but not Horton's s, nor O'Brien's brien.
test("name match: a word after an apostrophe", async () => {
  const town = [["Musée d'Orsay", { tourism: "museum" }], ["Rue de l’Église", { highway: "residential" }], ["Tim Horton's", { amenity: "cafe" }], ["O'Brien", { amenity: "pub" }], ["Bistro", { amenity: "bar", alt_name: "L'Opéra" }], ["", { building: "house", "addr:housenumber": "5", "addr:street": "Rue de l'Orme" }]].map(([name, t], i) => node(i + 1, { ...t, ...(name && { name }) }, -80.5 + i / 100, 43.45));
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    for (const [q, want] of [["name match 'orsay'", "n1"], ["name match 'dorsay'", "n1"], ["name match 'd''orsay musee'", "n1"], ["name match 'ors*'", "n1"], ["name match 'eglise'", "n2"], ["name match 'hortons'", "n3"], ["name match 's'", null], ["name match 'brien'", null], ["names match 'opera'", "n5"], ["name match 'opera'", null], ["address match '5 orme'", "n6"]]) {
      assert.deepEqual((await e.query(`select osm from pois where ${q}`)).rows, want ? [[want]] : [], q);
      assert.deepEqual((await e.query(`select count(*) from pois where ${q}`)).rows, [[want ? 1 : 0]], `count: ${q}`);
    }
    // (nearest()'s rows have pois' address too: the nearest address to a point.)
    const address = (await e.query("select address from pois where osm = 'n6'")).rows;
    assert.ok(address[0][0], "the house has an address");
    assert.deepEqual((await e.query("select address from nearest('addr:housenumber=%', (select geom from pois where osm = 'n6'), 1, 50)")).rows, address);
  } finally { await e.close(); b.close(); }
});

// A name and a match: read by the name, where that's less than all that have the match's words.
test("a match beside a name: by the name, not every row with the words", async () => {
  const at = (i) => ({ "addr:housenumber": String(i), "addr:street": "King Street", "addr:city": "Kitchener" });
  const town = [...Array.from({ length: 700 }, (_, i) => node(i + 1, { shop: "books", name: `Shop ${i % 50}`, ...at(i + 1) }, -80.5 + i / 1e4, 43.45)),
    node(801, { tourism: "attraction", name: "CN Tower", ...at(9) }, -80.5, 43.46), node(802, { tourism: "hotel", name: "CN Tower" }, -80.49, 43.46), node(803, { shop: "gift", name: "CN Tower Shop", alt_name: "Casa", ...at(10) }, -80.48, 43.46)];
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  // (Each its own: what one read, the next would have.)
  const ask = async (where) => {
    const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
    try { return await e.query(`select osm, address from pois where ${where}`); } finally { await e.close(); }
  };
  const ids = async (where) => (await ask(`${where} order by osm`)).rows.map((r) => r[0]);
  try {
    for (const [where, want] of [
      ["name = 'CN Tower' and address match 'kitchener'", ["n801"]], ["address match 'king st' and name = 'CN Tower'", ["n801"]], ["name = 'CN Tower' and address match 'waterloo'", []],
      ["name = 'CN Tower' and name match 'tower'", ["n801", "n802"]], ["name = 'CN Tower' and names match 'casa'", []], ["name like 'CN Tower%' and names match 'casa'", ["n803"]],
      ["name like 'cn tower%' and address match 'kitchener'", ["n801", "n803"]], ["name in ('CN Tower', 'CN Tower Shop', 'Nowhere') and address match 'kitchener'", ["n801", "n803"]],
      ["name = 'CN Tower' and tags ->> 'tourism' = 'hotel' and name match 'tower'", ["n802"]], ["name = 'CN Tower' and lon > -80.495 and lon < -80.4 and lat > 43 and lat < 44 and name match 'cn'", ["n802"]],
      ["name = 'Nowhere' and address match 'kitchener'", []], ["(name = 'CN Tower' or name = 'CN Tower Shop') and address match 'kitchener'", ["n801", "n803"]],
    ]) assert.deepEqual(await ids(where), want, where);
    assert.equal((await ids("name = 'Shop 7' and address match 'kitchener'")).length, 14);
    assert.equal((await ask("name = 'Shop 7' and address match 'kitchener' limit 5")).rows.length, 5);
    // (No more read than for the name alone.)
    const [name, both] = [await ask("name = 'CN Tower'"), await ask("name = 'CN Tower' and address match 'kitchener'")];
    assert.ok(both.bytes <= name.bytes, `${both.bytes} bytes, the name's alone ${name.bytes}`);
  } finally { b.close(); }
});

// A match and a tag the by-kind copy has no kinds of, in most of the map's blocks: by the words, not
// each block with the tag; and an or's other tags from the blocks already read.
test("a match and a common tag: by the words, where that's less (#1566)", async () => {
  // (Notes that don't pack down: blocks of a size that's worth choosing by.)
  let seed = 7;
  const note = () => Array.from({ length: 12 }, () => (seed = (seed * 48271) % 2147483647).toString(36)).join("");
  const tiles = Array.from({ length: 45 }, (_, t) => {
    const bbox = boxOf(8, 60 + t, 93), at = (i) => [bbox[0] + 0.1 + i / 2000, bbox[1] + 0.3];
    return { tip: t + 1, zoom: 8, bbox, records: Array.from({ length: 1500 }, (_, i) => node(t * 10000 + i + 1, { note: note(), name: i ? `Thing ${i % 90}` : "John Macdonald", ...(i % 10 === 5 && { artwork_type: "statue" }), ...(!i && t < 2 && { artwork_type: "statue" }), ...(!i && t === 2 && { memorial: "statue" }) }, ...at(i))) };
  });
  const b = await served(tiles, { tagix: true, names: { bbox: [-100, 40, -20, 46], crossings: [] } });
  const ask = async (where) => {
    const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0, budget: 100 });
    try { return await e.query(`select osm from pois where name match 'john macdonald'${where} order by osm`); } finally { await e.close(); }
  };
  try {
    const [name, tag, or] = [await ask(" and length(tags) > 0"), await ask(" and tags ->> 'artwork_type' = 'statue'"), await ask(" and (tags ->> 'artwork_type' = 'statue' or tags ->> 'memorial' = 'statue')")];
    assert.equal(name.rows.length, 45);
    assert.deepEqual(tag.rows, [["n1"], ["n10001"]]);
    assert.deepEqual(or.rows, [["n1"], ["n10001"], ["n20001"]]);
    // (To ask the tag's index what it'd take is a little more.)
    for (const r of [tag, or]) assert.ok(r.bytes < name.bytes * 1.25, `${r.bytes} bytes, the name's alone ${name.bytes}`);
  } finally { b.close(); }
});

// A start of more words than are looked up: what else is asked says what to read, and SQLite
// tests each; with nothing else, it's refused.
test("name match: a start of too many words, by a tag or a place", async () => {
  const town = Array.from({ length: 700 }, (_, i) => node(i + 1, { amenity: i % 100 ? "bar" : "cafe", name: `${i % 200 ? "Air" : "Old"}${String.fromCharCode(97 + i % 26, 97 + (i / 26 | 0) % 26, 97 + (i / 676 | 0))} Place` }, -80.5 + i / 1e4, 43.45));
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    const cafes = [["n101"], ["n301"], ["n501"]], near = "lon between -80.51 and -80.48945";
    for (const [q, want] of [
      [`tags ->> 'amenity' = 'cafe' and name match 'air*' order by 1`, cafes], [`tags ->> 'amenity' = 'cafe' and names match 'air*' order by 1`, cafes],
      // (A limit's of those that match, not of those read.)
      [`tags ->> 'amenity' = 'cafe' and name match 'air*' order by popularity desc, osm limit 3`, cafes],
      [`tags ->> 'amenity' = 'cafe' and name match 'old*' order by 1`, [["n1"], ["n201"], ["n401"], ["n601"]]],
      [`tags ->> 'amenity' = 'cafe' and name match 'place air*' order by 1`, cafes],
    ]) assert.deepEqual((await e.query(`select osm from pois where ${q}`)).rows, want, q);
    assert.equal((await e.query("select osm from pois where tags ->> 'amenity' = 'cafe' and name match 'air*' limit 2")).rows.length, 2);
    assert.deepEqual((await e.query(`select count(*) from pois where ${near} and lat > 43 and lat < 44 and name match 'air*'`)).rows, [[105]]);
    for (const q of ["select osm from pois where name match 'air*'", "select count(*) from pois where name match 'air*'"]) await assert.rejects(e.query(q), /^Error: match 'air\*' starts too many words to look up on its own\. Add a tag /, q);
  } finally { await e.close(); b.close(); }
});

// A name's pois of a box (or nowhere), asking only what the name index's rows say (name, osm,
// lon, lat, popularity, a count): from those rows, no block read but those of what a row stands
// for (#1507). The same rows as by their blocks (and length(tags): a column the rows haven't).
test("pois by name and a box, from the name index's rows: the same as by their blocks (#1507)", async () => {
  const cafe = (id, x, y, more = {}) => node(id, { amenity: "cafe", name: "Bean Café", ...more }, x, y);
  const town = [
    cafe(1, -80.48, 43.45), cafe(2, -80.4, 43.45), cafe(3, -80.4795, 43.4501), cafe(4, -80.50001, 43.45),
    node(5, { amenity: "cafe", name: "Other Café", alt_name: "Bean Café" }, -80.47, 43.45),
    way(6, { highway: "footway", name: "Bean Café" }, line([-80.47, 43.42], [-80.46, 43.42]), { j: [0, 1] }),
    way(7, { highway: "footway", name: "Bean Café" }, line([-80.44, 43.42], [-80.43, 43.42]), { j: [0, 1] }),
  ];
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  const fresh = async (q) => { const e = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 }); try { return await e.query(q); } finally { await e.close(); } };
  const box = "lon between -80.5 and -80.45 and lat between 43.4 and 43.5";
  try {
    for (const [cols, where, want] of [
      ["osm, lon, lat, popularity", `name = 'Bean Café' and ${box}`, [["n1", -80.48, 43.45, 0], ["n3", -80.4795, 43.4501, 0], ["w6", -80.465, 43.42, 0]]],
      ["count(*)", `name = 'Bean Café' and ${box}`, [[3]]],
      ["osm, lon", "name = 'Bean Café'", [["n1", -80.48], ["n2", -80.4], ["n3", -80.4795], ["n4", -80.50001], ["w6", -80.465], ["w7", -80.435]]],
      ["name, osm", `name like 'bean%' and ${box}`, [["Bean Café", "n1"], ["Bean Café", "n3"], ["Bean Café", "w6"]]],
      // (geom: the point, as GeoJSON.)
      ["osm, json_extract(geom, '$.type')", `name = 'Bean Café' and ${box}`, [["n1", "Point"], ["n3", "Point"], ["w6", "Point"]]],
    ]) {
      const order = cols === "count(*)" ? "" : " order by osm";
      const round = (rows) => rows.map((r) => r.map((v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1e5) / 1e5 : v)));
      const [by, read] = [await fresh(`select ${cols} from pois where ${where}${order}`), await fresh(`select ${cols} from pois where ${where} and length(tags) > 0${order}`)];
      assert.deepEqual(round(by.rows), want, where);
      assert.deepEqual(by.rows, read.rows, `${cols} where ${where}: as by their blocks`);
    }
    // (Of features that are their rows' own: no block of theirs read.)
    const own = `name = 'Bean Café' and lon between -80.475 and -80.45 and lat between 43.4 and 43.5`;
    const [by, read] = [await fresh(`select osm, round(lon, 5), geom from pois where ${own}`), await fresh(`select osm, round(lon, 5), geom from pois where ${own} and length(tags) > 0`)];
    assert.deepEqual(by.rows, read.rows);
    assert.deepEqual(by.rows.map((r) => r.slice(0, 2)), [["w6", -80.465]]);
    assert.ok(by.requests < read.requests && by.bytes < read.bytes, `${by.requests} requests, ${by.bytes} bytes; by their blocks ${read.requests}, ${read.bytes}`);
  } finally { b.close(); }
});

test("a join of pois on within() a with's shapes: one read of them all, the same rows (#1533)", async () => {
  const campus = (id, name, x, y, d) => way(id, { amenity: "university", name }, square(x, y, d));
  const lot = (id, name, x, y) => node(id, { amenity: "parking", ...(name ? { name } : {}) }, x, y);
  const town = [
    // (Two that overlap, one far off, one with no parking.)
    campus(1, "North", -80.5, 43.45, 0.02), campus(2, "East", -80.49, 43.44, 0.02), campus(3, "Far", -80.35, 43.55, 0.01), campus(4, "Empty", -80.4, 43.35, 0.005),
    lot(11, "Lot 1", -80.495, 43.455), lot(12, null, -80.485, 43.455), lot(13, "Lot 3", -80.475, 43.445), lot(14, "B6", -80.345, 43.555), lot(15, "Out", -80.45, 43.5),
    node(16, { amenity: "cafe", name: "Not parking" }, -80.495, 43.455),
  ];
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }]);
  const fresh = async (q) => { const e = await openSql({ goblin: b.url, cache: 0 }); try { return await e.query(q); } finally { await e.close(); } };
  const unis = "with unis as (select name, osm, shape from pois where tags ->> 'amenity' = 'university')";
  const cols = "u.name, count(p.osm), count(p.name), group_concat(p.osm)";
  try {
    const joined = await fresh(`${unis} select ${cols} from unis u left join pois p on p.tags ->> 'amenity' = 'parking' and within(p.geom, u.shape) group by u.osm order by u.name`);
    // (As a row at a time: the comma's join, which isn't rewritten.)
    const each = await fresh(`${unis} select ${cols} from unis u, pois p where p.tags ->> 'amenity' = 'parking' and within(p.geom, u.shape) group by u.osm order by u.name`);
    const sorted = (rows) => rows.map((r) => [...r.slice(0, 3), r[3]?.split(",").sort().join(",") ?? null]);
    assert.deepEqual(sorted(joined.rows), [["East", 2, 1, "n12,n13"], ["Empty", 0, 0, null], ["Far", 1, 1, "n14"], ["North", 2, 1, "n11,n12"]]);
    assert.deepEqual(sorted(joined.rows).filter((r) => r[1]), sorted(each.rows));
  } finally { b.close(); }
});

test("pois by name, by address and crossings", async () => {
  const addr = (id, number, street, x, y) => node(id, { "addr:housenumber": number, "addr:street": street }, x, y);
  const road = (id, name, a, b, j) => way(id, { highway: "residential", name }, line(a, b), { j });
  const town = [
    node(1, { amenity: "cafe", name: "Mud Lake Café", alt_name: "Old Mill" }, -80.5, 43.45), node(2, { amenity: "cafe", name: "Lake Lake" }, -80.49, 43.45), node(3, { amenity: "bar", name: "The Mill" }, -80.48, 43.45),
    node(4, { amenity: "cafe", name: "渋谷駅カフェ" }, -80.47, 43.45),
    addr(10, "54-56", "Queen Street North", -80.49, 43.44), addr(11, "404;406", "King Street", -80.5, 43.45), addr(12, "35", "Dekay Street", -80.51, 43.46), addr(13, "35", "Dekay Street", -80.52, 43.47),
    road(20, "King Street", [-80.5, 43.4], [-80.5, 43.41], [0, 1]), road(21, "Weber Street", [-80.51, 43.41], [-80.5, 43.41], [0, 1]),
    node(30, { place: "city", name: "Kitchener" }, -80.49, 43.45), node(31, { amenity: "cafe", name: "Corner Café", "addr:housenumber": "1", "addr:street": "King Street", "addr:city": "Berlin" }, -80.5, 43.451),
  ];
  const b = await served([{ tip: 1, zoom: 8, bbox: TILE, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [[-80.5, 43.41, "King Street", "Weber Street"]] } });
  const named = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    for (const [q, want] of [
      ["select name from pois where name like 'MUD lake%'", [["Mud Lake Café"]]],
      // (Every word, in any order, as normalized: a word anywhere; the last word's start.)
      ["select name, osm from pois where name match 'lake' order by 1", [["Lake Lake", "n2"], ["Mud Lake Café", "n1"]]],
      ["select name from pois where name match 'CAFE mud'", [["Mud Lake Café"]]],
      ["select name from pois where name match 'mud caf*'", [["Mud Lake Café"]]],
      ["select name from pois where name match 'mud mill'", []],
      // (Any of its names: an alt_name's words too.)
      ["select name, names, alt_name from pois where names match 'mill' order by 1", [["Mud Lake Café", "Mud Lake Café;Old Mill", "Old Mill"], ["The Mill", "The Mill", null]]],
      ["select name from pois where name match 'mill'", [["The Mill"]]],
      ["select count(*) from pois where names match 'mill'", [[2]]],
      ["select count(*) from pois where name match 'lake'", [[2]]],
      ["select name from pois where name match 'lake' or name = 'The Mill' order by 1", [["Lake Lake"], ["Mud Lake Café"], ["The Mill"]]],
      ["select name from pois where name in ('Lake Lake', 'The Mill', 'Nowhere') order by 1", [["Lake Lake"], ["The Mill"]]],
      // (Japanese, Chinese and Korean, written without spaces: by characters and pairs of them.)
      ["select name from pois where name match '谷駅'", [["渋谷駅カフェ"]]],
      ["select name from pois where name match 'カフェ 渋谷'", [["渋谷駅カフェ"]]],
      ["select count(*) from pois where name match '駅谷'", [[0]]],
      // (Its address: number, street, city, and the town it's in where that isn't its city.)
      ["select osm, address from pois where address match 'dekay' order by 1", [["n12", "35 Dekay Street, Kitchener"], ["n13", "35 Dekay Street, Kitchener"]]],
      ["select count(*) from pois where address match '35 dekay st kitchener'", [[2]]],
      ["select osm from pois where address match '35 deka*' order by 1", [["n12"], ["n13"]]],
      ["select osm from pois where address match '54-56 queen st n'", [["n10"]]],
      ["select osm from pois where address match '406 king street'", [["n11"]]],
      ["select name, address from pois where address match '1 king st berlin'", [["Corner Café", "1 King Street, Berlin, Kitchener"]]],
      ["select count(*) from pois where address match 'king st kitchener'", [[2]]],
      ["select count(*) from pois where address match 'dekay waterloo'", [[0]]],
      // (Not a name's words, nor a name an address's.)
      ["select count(*) from pois where name match 'dekay'", [[0]]],
      ["select count(*) from pois where address match 'café'", [[0]]],
      ["select address from pois where name = 'Lake Lake'", [[null]]],
      ["select round(lon, 4), round(lat, 4) from crossings where a = 'King Street' and b = 'Weber Street'", [[-80.5, 43.41]]],
      ["select count(*) from crossings where b = 'King Street' and a = 'Weber Street'", [[1]]],
    ]) assert.deepEqual((await named.query(q)).rows, want, q);
    await assert.rejects(named.query("select * from addresses"), /no such table: addresses/);
  } finally { await named.close(); b.close(); }
});

test("an address match's count: a building in two tiles' blocks once (#1561)", async () => {
  const addr = { "addr:housenumber": "35", "addr:street": "Dekay Street" };
  // (Across two zoom 10 tiles' edge, x = -80.50781: in each one's records.)
  const { boxOf } = await import("../js/goblin/tilesbin.js");
  const big = way(40, { building: "yes", ...addr }, square(-80.5098, 43.45, 0.004), { p: [-80.5078, 43.452] });
  const west = [big, node(41, { ...addr }, -80.52, 43.45), node(30, { place: "city", name: "Kitchener" }, -80.52, 43.451)];
  const east = [big, node(42, { ...addr }, -80.49, 43.45)];
  const b = await served([{ tip: 1, zoom: 10, bbox: boxOf(10, 282, 374), records: west }, { tip: 2, zoom: 10, bbox: boxOf(10, 283, 374), records: east }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [] } });
  const named = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
  try {
    const q = "from pois where address match '35 dekay st'";
    assert.deepEqual((await named.query(`select osm ${q} order by 1`)).rows, [["n41"], ["n42"], ["w40"]]);
    assert.deepEqual((await named.query(`select count(*) ${q}`)).rows, [[3]]);
    // (Of a build without split_addresses: each looked up.)
    const { readFileSync, writeFileSync } = await import("node:fs");
    const words = `${b.dir}/names/words.json`, j = JSON.parse(readFileSync(words));
    assert.equal(j.split_addresses, true);
    delete j.split_addresses;
    writeFileSync(words, JSON.stringify(j));
    const old = await openSql({ goblin: b.url, names: `${b.url}/names`, cache: 0 });
    try { assert.deepEqual((await old.query(`select count(*) ${q}`)).rows, [[3]]); } finally { await old.close(); }
  } finally { await named.close(); b.close(); }
});

test("a query that keeps too much stops, and says what to do", async () => {
  const own = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 });
  const kept = (n) => own.query(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${n}), k as materialized (select i, zeroblob(1000000) as b from n) select count(*) from k`);
  try {
    assert.deepEqual((await own.query("pragma hard_heap_limit")).rows, [[2e9]]);
    await own.query("pragma hard_heap_limit = 50000000"); // (Less, for the test to be quick.)
    await assert.rejects(kept(1000), /too much to hold: this query ran out of memory partway\. Leave shape and tags out/);
    assert.deepEqual((await kept(10)).rows, [[10]]);
  } finally { await own.close(); }
});

test("a tag beside a number, a point's area: an error that says what to write", async () => {
  for (const [q, want] of [
    ["select osm from pois where tags ->> 'maxspeed' > 50 and lat > 0", /use cast\(tags ->> 'maxspeed' as real\) > 50$/],
    ["select osm from pois where area(geom) > 5 and lat > 0", /geom is a point\. Write area\(shape\)$/],
  ]) await assert.rejects(sql.query(q), want);
  await assert.rejects(sql.query("select osm from pois where tags ->> 'maxspeed' = :n and lat > 0", { params: { n: 50 } }), /use tags ->> 'maxspeed' = cast\(:n as text\)$/);
  // (What's to be written instead runs.)
  await sql.query("select osm from pois where cast(tags ->> 'maxspeed' as real) > 50 and tags ->> 'a' = cast(:n as text) and lat > 0", { params: { n: 50 } });
});

test("notes: what a query leaves out, or didn't find, that may surprise", async () => {
  const notes = async (c) => (await sql.query(`select osm from pois where ${c} and lat > 0`)).notes;
  assert.match((await notes("tags ->> 'leisure' != 'park'"))[0], /^NULL values are dropped; prefer `tags ->> 'leisure' is not 'park'` to keep unknown values$/);
  assert.equal(await notes("tags ->> 'leisure' = 'park'"), undefined);
  assert.deepEqual(await notes("name = 'mud lake'"), ["`name = 'mud lake'` is case sensitive -- use `name like 'mud lake'` to ignore case"]);
  assert.equal(await notes("name = 'Mud Lake'"), undefined);
});
