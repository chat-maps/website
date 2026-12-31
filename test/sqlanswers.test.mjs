// SPDX-License-Identifier: AGPL-3.0-only
// More of the SQL engine's answers (tools/sql-rs, as the page's WASM; test/sqltables.test.mjs
// has most): what the first engine's tests had and those there didn't. Checked by SQLite's own
// of the rows copied, or by the records themselves.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openSql } from "../tools/sql/index.mjs";
import { openEngine } from "../js/sqlwasm/engine.js";
import { boxOf } from "../js/goblin/tilesbin.js";
import { served } from "./goblin.helper.mjs";

const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const line = (...c) => ({ type: "LineString", coordinates: c }), pt = (x, y) => ({ type: "Point", coordinates: [x, y] });
const j = (g) => `'${JSON.stringify(g).replaceAll("'", "''")}'`;
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const osm = (r) => r.t + r.id;

// Four zoom-8 tiles side by side, and a zoom-2 one over them (a sea's few).
const tiles = [0, 1, 2, 3].map((k) => ({ tip: k + 1, zoom: 8, bbox: boxOf(8, 70 + (k % 2), 93 + (k >> 1)), records: [] }));
const [west] = tiles[0].bbox, south = Math.min(...tiles.map((t) => t.bbox[1])), east = tiles[1].bbox[2], north = Math.max(...tiles.map((t) => t.bbox[3]));
const ALL = `lon between ${west} and ${east} and lat between ${south} and ${north}`;
tiles.forEach(({ bbox: [w, s, e, n], records }, k) => {
  const at = () => [w + (0.05 + 0.9 * rnd()) * (e - w), s + (0.05 + 0.9 * rnd()) * (n - s)], id = (i) => k * 10000 + i;
  for (let i = 1; i <= 1500; i++) records.push({ t: "n", id: id(i), tags: { amenity: i % 30 ? "bench" : "cafe", note: `N${Math.floor(rnd() * 1e9)}`, ...(i % 30 === 0 && { brand: "Joe" }), ...(i % 300 === 0 && { surface: "paved" }) }, p: at() });
  // Lakes of every size, two in five with an item of some rank. (Each with a kilobyte of text: near blocks are read as one.)
  for (let i = 1; i <= 150; i++) { const [x, y] = at(); records.push({ t: "w", id: id(i), tags: { natural: "water", note: Array.from({ length: 110 }, () => Math.floor(rnd() * 1e9).toString(36)).join(" "), ...(i % 5 < 2 && { wikidata: `Q${id(i)}` }) }, g: square(x, y, 0.0002 * 2 ** (6 * rnd())) }); }
  // Roads, whose surface the by-kind copy (and so the tag index) hasn't; a building with the cafés' brand.
  for (let i = 201; i <= 500; i++) { const [x, y] = at(); records.push({ t: "w", id: id(i), tags: { highway: "service", surface: i % 100 ? "asphalt" : "paved" }, g: line([x, y], [x + 0.001, y]) }); }
  const [x, y] = at();
  records.push({ t: "w", id: id(600), tags: { building: "yes", brand: "Joe" }, g: square(x, y, 0.0001) });
  // (A few of a kind in every theme, as the planet has: the build says of each which kinds the copy has.)
  records.push({ t: "w", id: id(601), tags: { building: "yes", power: "substation" }, g: square(x, y, 0.0001) }, { t: "w", id: id(602), tags: { highway: "track", power: "line" }, g: line([x, y], [x + 0.001, y]) }, { t: "n", id: id(1601), tags: { highway: "crossing" }, p: [x, y] });
});
// (Two's: a road filed in the east tile, that runs west into the first.)
const [mid, up] = [tiles[0].bbox[2], tiles[0].bbox[1] + 0.3];
tiles[1].records.push({ t: "w", id: 19001, tags: { highway: "motorway", name: "Long Road" }, g: line([mid + 0.9, up], [mid + 0.4, up + 0.01], [mid - 0.4, up]) });
const sea = { tip: 5, zoom: 2, bbox: [-90, 0, 0, 66.51326], records: Array.from({ length: 40 }, (_, i) => ({ t: "n", id: 90001 + i, tags: { route: "ferry" }, p: [west + rnd() * (east - west), south + rnd() * (north - south)] })) };
// (One of members in every tile, of two roles; and one that isn't there.)
const [lakes, stops] = ["water", "bench"].map((v) => tiles.flatMap((t) => t.records.filter((r) => (r.tags.natural ?? r.tags.amenity) === v).slice(0, 90)));
const MEMBERS = [...lakes.flatMap((r, i) => [[r.t, r.id, ""], [stops[i].t, stops[i].id, "stop"]]), ["w", 999999, ""]];
tiles[0].records.push({ t: "r", id: 50, tags: { type: "route", ref: "50" }, p: [west + 0.5, south + 0.5], b: [west, south, east, north], m: MEMBERS });
const many = [...tiles, sea], records = many.flatMap((t) => t.records);

// One tile of odd ones, for what a row says.
const box = [-81.5625, 43.06889, -80.15625, 44.08758], HERE = "lon between -81.5 and -80.2 and lat between 43.1 and 44";
const odd = [
  // (An id a node, a way and a relation all have.)
  { t: "n", id: 7, tags: { highway: "bus_stop", name: "Café \u{1F68C} \"Q\"" }, p: [-80.41, 43.41], pa: [7] },
  { t: "w", id: 7, tags: { highway: "primary", name: "King Street" }, g: line([-80.5, 43.4], [-80.45, 43.4]), pa: [7] },
  { t: "r", id: 7, tags: { highway: "path", type: "route" }, p: [-80.4, 43.42], b: [-80.41, 43.41, -80.39, 43.43], m: [["w", 7, ""], ["n", 7, "stop"]] },
  // (One with no shape of its own: its box and point.)
  { t: "w", id: 9, tags: { building: "yes" }, p: [-80.45, 43.45], b: [-80.451, 43.449, -80.449, 43.451] },
  { t: "w", id: 21, tags: { building: "yes", shop: "bakery" }, g: square(-80.6, 43.5, 0.0002) },
  // (A road whose next point is 4 m east, then north; one with a point twice.)
  { t: "w", id: 30, tags: { highway: "steps" }, g: line([-80.7, 43.5], [-80.69995, 43.5], [-80.69995, 43.501]), j: [0] },
  { t: "w", id: 31, tags: { highway: "corridor" }, g: line([-80.72, 43.5], [-80.72, 43.51], [-80.72, 43.51], [-80.71, 43.51]), j: [0, 1, 3] },
  ...["cheese", "milk;cheese", " eggs ; cheese", "cheese;milk;cheese", "cheesecake", "drinks"].map((vending, i) => ({ t: "n", id: 40 + i, tags: { amenity: "vending_machine", vending }, p: [-80.8 + i * 0.01, 43.6] })),
  { t: "n", id: 50, tags: { shop: "deli", brand: "Milk;Cheese" }, p: [-80.8, 43.61] },
  { t: "n", id: 51, tags: { shop: "Deli", "a b": "x", "q\"t": "y", n: "5" }, p: [-80.81, 43.61] },
  ...Array.from({ length: 30 }, (_, i) => ({ t: "n", id: 1000 + i, tags: { amenity: "fast_food", name: `St ${i * 2}` }, p: [-80.49 + i * 0.001, 43.405] })),
  ...Array.from({ length: 200 }, (_, i) => ({ t: "w", id: 2000 + i, tags: { highway: i % 3 ? "residential" : "tertiary", ...(i % 11 && { name: `St ${i % 50}` }) }, g: line([-80.5 + (i % 20) * 0.001, 43.4 + Math.floor(i / 20) * 0.001], [-80.4995 + (i % 20) * 0.001, 43.4 + Math.floor(i / 20) * 0.001]) })),
];

let a, b, wide, one;
before(async () => {
  [a, b] = await Promise.all([
    served(many, { qrank: `Entity,QRank\n${records.filter((r) => r.tags.wikidata).map((r) => `${r.tags.wikidata},${Math.round(10 ** (1 + 6 * rnd()))}`).join("\n")}\n`, env: { BLOCK: "2000", BLOCK_KB: "2", CELL_MAX: "2000" } }),
    served([{ tip: 1, zoom: 8, bbox: box, records: odd }]),
  ]);
  [wide, one] = await Promise.all([a, b].map((x) => openSql({ goblin: x.url, names: `${x.url}/names`, cache: 0 })));
});
after(async () => { await Promise.all([wide?.close(), one?.close()]); a?.close(); b?.close(); });
const rows = async (sql, q, params) => (await sql.query(q, { params, budget: 100 })).rows;
const ids = async (sql, where) => (await rows(sql, `select osm from pois where ${where}`)).flat().sort();
const fresh = async (use) => { const s = await openSql({ goblin: a.url, names: `${a.url}/names`, cache: 0 }); try { return await use(s); } finally { await s.close(); } };
const COPY = `create temp table pois_copy as select osm, name, tags, lon, lat, geom, shape from pois where ${HERE}; `;
async function same(q, some = true) {
  const got = await rows(one, q), want = await rows(one, COPY + q.replace(/\b(from|join|,) pois\b/g, "$1 pois_copy"));
  assert.deepEqual(got, want, q);
  if (some) assert.ok(got.length, q);
}

test("a limit with no tag: a few tiles read, not all; each feature once; without it, over budget", async () => {
  const count = (await rows(wide, `select count(*), count(distinct osm) from pois where ${ALL}`))[0];
  assert.deepEqual(count, [records.length, records.length]);
  const whole = await fresh((s) => s.query(`select count(*) from pois where ${ALL}`, { budget: 100 }));
  const few = await fresh((s) => s.query(`select osm from pois where ${ALL} limit 10`, { budget: 100 }));
  assert.equal(new Set(few.rows.flat()).size, 10);
  assert.ok(few.bytes < 0.6 * whole.bytes, `${few.bytes} of ${whole.bytes}`);
  const budget = 0.8 * whole.bytes / 1048576;
  await fresh((s) => assert.rejects(s.query(`select count(*) from pois where ${ALL}`, { budget }), (e) => e.overBudget));
  assert.equal((await fresh((s) => s.query(`select osm from pois where ${ALL} limit 10`, { budget }))).rows.length, 10);
  assert.equal(new Set(await ids(wide, `${ALL} limit 7000`)).size, 7000);
});

// (SQLite says a limit only if it hands over every condition: #1128.)
test("a limit beside a condition that's SQLite's own: a few read, not all; the same rows", async () => {
  const q = `select osm from pois where ${ALL}`, size = async (q) => (await fresh((s) => s.query(q, { budget: 100 }))).bytes;
  const all = new Set((await rows(wide, q)).flat()), whole = await size(q);
  for (const cond of ["not tags is null", "length(tags) > 3", "(osm = 'w1' or length(osm) > 1)"]) {
    const bytes = await size(`${q} and ${cond} limit 5`);
    assert.ok(bytes < 0.6 * whole, `${cond}: ${bytes} bytes, of ${whole}`);
    for (const [limit, n] of [["5", 5], ["5 offset 3", 5], ["100000", all.size], ["100000 offset 7", all.size - 7]]) {
      const got = await ids(wide, `${ALL} and ${cond} limit ${limit}`);
      assert.ok(got.length === n && new Set(got).size === n && got.every((o) => all.has(o)), `${cond} limit ${limit}: ${got.length}`);
    }
  }
  assert.deepEqual(await ids(wide, `${ALL} and length(osm) > 99 limit 5`), []);
});

test("over budget: what it needs, and what to add to the query", async () => {
  const over = (q, want) => fresh((s) => assert.rejects(s.query(q, { budget: 0.05 }), (e) => {
    assert.match(e.message, /^over budget: this query needs at least [\d.]+ (kB|MB), over its 51 kB budget/);
    assert.ok(e.overBudget && want.test(e.message), `${q}: ${e.message}`);
    return true;
  }));
  const cafe = "\\(tags ->> 'amenity' = 'cafe'\\)";
  await over(`select osm from pois where ${ALL}`, new RegExp(`budget\\. It reads everything in that box\\. Add a tag ${cafe}, or a smaller box$`));
  await over(`select osm, note from (select osm, tags ->> 'note' note from pois where tags ->> 'natural' = 'water')`, /budget\. It reads every feature with natural=water, anywhere\. Add a box: within\(geom, 'Kitchener'\)$/);
  await over("select osm from pois where has_tag(tags, 'surface')", new RegExp(`budget\\. It reads every feature with surface=\\*, anywhere\\. The tag index doesn't have every feature with surface: .* Add another tag ${cafe}, or a box: within`));
  // (What looks as if it'd make it read less, but doesn't.)
  await over(`select osm from pois where ${ALL} order by popularity desc limit 5`, /The limit doesn't help, as it's sorted by popularity after reading \(with a tag, it can stop early\)\. Add/);
  await over("select osm from pois where tags ->> 'natural' = 'water' order by name limit 5", /The limit doesn't help, as it's sorted by name after reading\. Add/);
  await over("select osm from pois where tags ->> 'natural' = 'water' and tags ->> 'water' like '%x%' and area(shape) > 5", /anywhere\. water and area\(shape\) are only checked after reading\. Add/);
  // (With neither, not a number that wouldn't be enough.)
  for (const [q, end] of [["select count(*) from pois", "$"], ["select osm from pois order by popularity desc", "$"], ["select osm from pois limit 5000", "\\. \\(With the limit: \\d+ found, of the 5000 asked for\\)$"]]) {
    await fresh((s) => assert.rejects(s.query(q, { budget: 0.05 }), (e) => e.overBudget && new RegExp(`^over budget: with no tag and no box, this query reads the whole planet, over its 51 kB budget\\. Add a tag ${cafe}, or a box: within\\(geom, 'Kitchener'\\)${end}`).test(e.message) || assert.fail(`${q}: ${e.message}`)));
  }
  await over("select osm from pois where tags ->> 'natural' = 'water'", /budget\. It reads every feature with natural=water, anywhere\. Add a box: within\(geom, 'Kitchener'\)$/);
  // (What it has that doesn't make it read less: what to write in its place, not what to add, #1393.)
  for (const [q, use] of [["where tags->'natural' = 'water'", "tags->>'natural'"], ["where within(shape, 'Kitchener')", "within(geom, 'Kitchener')` for what's in it, or `intersects(shape, 'Kitchener')` for what's partly in it too"], ["order by distance(geom, '{}') limit 5", "select name, distance from nearest('amenity=cafe', '{}', 5)"]]) {
    await fresh((s) => assert.rejects(s.query(`select osm from pois ${q}`, { budget: 0.05 }), (e) => e.overBudget && /^over budget: this query reads the whole planet, over its 51 kB budget\. /.test(e.message) && e.message.replace(/`$/, "").endsWith(` -- use \`${use}`) || assert.fail(`${q}: ${e.message}`)));
  }
  await over(`select osm from pois where ${ALL} limit 5000`, /or a smaller box\. \(With the limit: \d+ found, of the 5000 asked for\)$/);
  // (Its bytes held against it as they're asked for, not once they come, #806: never more sent than it says.)
  a.sent = 0;
  await over(`select osm from pois where ${ALL}`, /budget/);
  assert.ok(a.sent <= 0.05 * 1048576, `${a.sent} bytes sent`);
});

test("biggest, longest (#1267) and most popular first: for a limit, fewer bytes than them all, and the same rows", async () => {
  for (const by of ["popularity", "area(shape)", "line_length(shape)"]) {
    const q = `select osm, ${by} from pois where tags ->> 'natural' = 'water' and ${ALL}`;
    const all = await fresh((s) => s.query(q, { budget: 100 })), top = await fresh((s) => s.query(`${q} order by ${by} desc limit 5`, { budget: 100 }));
    assert.equal(all.rows.length, 600);
    const want = all.rows.map((r) => r[1]).sort((x, y) => y - x);
    assert.ok(want[0] > want[5] && want[4] > 0);
    assert.deepEqual(top.rows.map((r) => r[1]), want.slice(0, 5), by);
    assert.ok(top.bytes < all.bytes, `${by}: ${top.bytes} of ${all.bytes}`);
    assert.deepEqual((await rows(wide, `${q} order by ${by} desc`)).map((r) => r[1]), want, `${by}, all`);
    assert.deepEqual((await rows(wide, `${q} order by ${by} limit 5`)).map((r) => r[1]), want.slice(-5).reverse(), `${by}, least`);
  }
});

test("no by-kind copy, and no ranks: the same order from the tiles, popularity 0", async () => {
  const plain = await served([tiles[0]], { kinds: false }), s = await openSql({ goblin: plain.url, names: `${plain.url}/names`, cache: 0 });
  try {
    const q = `select area(shape), popularity from pois where tags ->> 'natural' = 'water' and ${ALL}`, all = await rows(s, q);
    assert.equal(all.length, 150);
    assert.deepEqual((await rows(s, `${q} order by area(shape) desc limit 9`)).map((r) => r[0]), all.map((r) => r[0]).sort((x, y) => y - x).slice(0, 9));
    assert.ok(all.every(([, p]) => !p));
    assert.equal((await rows(s, `${q} order by popularity desc limit 9`)).length, 9);
  } finally { await s.close(); plain.close(); }
});

// The tag index has only what the by-kind copy has: never part of the answer as if it were all.
test("a tag some features of which the copy hasn't: every one, anywhere and in a box; another tag with it", async () => {
  const of = (f) => records.filter((r) => f(r.tags)).map(osm).sort();
  for (const at of ["1", ALL]) for (const [cond, f] of [
    ["has_tag(tags, 'brand=Joe')", (t) => t.brand], ["has_tag(tags, 'surface=paved')", (t) => t.surface === "paved"], ["has_tag(tags, 'surface')", (t) => t.surface],
    ["has_tag(tags, 'surface=paved') and tags ->> 'amenity' = 'cafe'", (t) => t.surface === "paved" && t.amenity], ["tags ->> 'highway' = 'service' and has_tag(tags, 'surface=paved')", (t) => t.surface === "paved" && t.highway],
  ]) {
    assert.deepEqual(await ids(wide, `${cond} and ${at}`), of(f), `${cond}, ${at}`);
  }
  // (With a limit: as many as there are, up to it.)
  const n = of((t) => t.surface === "paved").length;
  for (const limit of [3, n, n + 50]) assert.equal(new Set(await ids(wide, `has_tag(tags, 'surface=paved') limit ${limit}`)).size, Math.min(n, limit));
  // (And with the copy made to leave every stray out.)
  const thin = await served([tiles[0]], { env: { WIDEN_MAX: "0", BLOCK_KB: "2" } }), s = await openSql({ goblin: thin.url, names: `${thin.url}/names`, cache: 0 });
  try { for (const at of ["1", ALL]) assert.ok((await ids(s, `has_tag(tags, 'brand=Joe') and ${at}`)).includes("w600"), at); } finally { await s.close(); thin.close(); }
});

test("a tag that's no kind (a brand), alone or beside one, in an area of many tiles: every one there, and not all the world's blocks nor the tiles' heads read (#1451)", async () => {
  // (Eight by eight tiles: one shop of the brand in each, and in the eastern three columns hundreds.)
  const text = () => Array.from({ length: 90 }, () => Math.floor(rnd() * 1e9).toString(36)).join(" ");
  const grid = Array.from({ length: 64 }, (_, k) => ({ tip: k + 1, zoom: 8, bbox: boxOf(8, 64 + (k % 8), 88 + (k >> 3)), records: [] }));
  grid.forEach(({ bbox: [w, s, e, n], records }, k) => {
    for (let i = 1; i <= 250; i++) {
      const far = i === 1 || (k % 8 > 4 && i % 2 === 0);
      records.push({ t: "n", id: k * 1000 + i, tags: { shop: i % 3 ? "clothes" : "shoes", note: text(), ...(far && { brand: "Far" }), ...(i % 50 === 1 && { level: "1" }) }, p: [w + (0.05 + 0.9 * rnd()) * (e - w), s + (0.05 + 0.9 * rnd()) * (n - s)] });
    }
    // (Roads and buildings with it too: the by-kind copy hasn't all of the brand's.)
    records.push({ t: "w", id: k * 1000 + 900, tags: { building: "yes", brand: "Far" }, g: square((w + e) / 2, (s + n) / 2, 0.0001) });
  });
  const x = await served(grid, { tagix: true });
  const west = grid.filter((_, k) => k % 8 < 5), box = [0, 1, 2, 3].map((i) => Math[i < 2 ? "min" : "max"](...west.map((t) => t.bbox[i])));
  const at = `lon between ${box[0]} and ${box[2]} and lat between ${box[1]} and ${box[3]}`;
  try {
    const all = statSync(join(x.dir, "tiles.0.pack")).size;
    for (const [cond, f] of [["tags ->> 'brand' = 'Far'", () => true], ["tags ->> 'brand' = 'Far' and tags ->> 'level' = '1'", (t) => t.level], ["tags ->> 'brand' = 'Far' and tags ->> 'shop' = 'clothes'", (t) => t.shop === "clothes"]]) {
      const s = await openSql({ goblin: x.url, names: `${x.url}/names`, cache: 0 });
      try {
        x.sent = 0;
        assert.deepEqual(await ids(s, `${cond} and ${at}`), west.flatMap((t) => t.records).filter((r) => r.tags.brand && f(r.tags)).map(osm).sort(), cond);
        assert.ok(x.sent < all / 2, `${cond}: ${x.sent} of ${all}`);
      } finally { await s.close(); }
    }
    // (Over budget: not said to be missing from the index, which has them all, #1478.)
    const s = await openSql({ goblin: x.url, names: `${x.url}/names`, cache: 0 });
    try {
      await assert.rejects(s.query("select osm from pois where tags ->> 'brand' = 'Far'", { budget: 0.03 }), (e) => e.overBudget && /budget\. It reads every feature with brand=Far, anywhere\. The features with brand are spread over many places in the data\. Add another tag \(.*\), or a box: within/.test(e.message) || assert.fail(e.message));
    } finally { await s.close(); }
  } finally { x.close(); }
});

test("a tag of features of many kinds: read from the kind most of them have (#1476)", async () => {
  // (Museums, each something else too, whose kind is before tourism=museum's in the pack; and more of each of those.)
  const [w, s, e, n] = boxOf(8, 70, 93), note = () => Array.from({ length: 60 }, () => Math.floor(rnd() * 1e9).toString(36)).join(" ");
  const at = () => [w + (0.05 + 0.9 * rnd()) * (e - w), s + (0.05 + 0.9 * rnd()) * (n - s)];
  const records = Array.from({ length: 6000 }, (_, i) => ({ t: "n", id: i + 1, tags: { amenity: `a${i % 60}`, note: note(), ...(i % 17 === 0 && { tourism: "museum", museum: i % 3 ? "art" : "history" }) }, p: at() }));
  const x = await served([{ tip: 1, zoom: 8, bbox: [w, s, e, n], records }], { env: { BLOCK: "20000" } });
  try {
    const sent = [];
    for (const cond of ["tags ->> 'museum' is not null", "tags ->> 'tourism' = 'museum'"]) {
      const db = await openSql({ goblin: x.url, names: `${x.url}/names`, cache: 0 });
      x.sent = 0;
      try { assert.deepEqual(await ids(db, cond), records.filter((r) => r.tags.museum).map(osm).sort(), cond); } finally { await db.close(); }
      sent.push(x.sent);
    }
    assert.ok(sent[0] < 1.3 * sent[1], `${sent[0]} bytes, ${sent[1]} by tourism=museum`);
  } finally { x.close(); }
});

test("a tag's values, and how many features have each: by the tag index alone, as the rows say (#1477)", async () => {
  const text = () => Array.from({ length: 180 }, () => Math.floor(rnd() * 1e9).toString(36)).join(" ");
  const two = [0, 1].map((k) => ({ tip: k + 1, zoom: 8, bbox: boxOf(8, 70 + k, 93), records: [] }));
  two.forEach(({ bbox: [w, s, e, n], records }, k) => {
    for (let i = 1; i <= 3000; i++) {
      const tags = { shop: i % 3 ? "clothes" : "shoes", note: text(), ...(i % 7 === 0 && { museum: ["art", "Art", "history"][i % 3] }) };
      records.push({ t: "n", id: k * 10000 + i, tags, p: [w + (0.05 + 0.9 * rnd()) * (e - w), s + (0.05 + 0.9 * rnd()) * (n - s)] });
    }
  });
  // (In both tiles: a feature to count once.)
  const [, s, east, n] = two[0].bbox, both = { t: "w", id: 5, tags: { building: "yes", museum: "local" }, g: square(east - 0.001, (s + n) / 2, 0.002) };
  two.forEach((t) => t.records.push(both));
  const [x, y] = [await served(two, { tagix: true }), await served(two)];
  try {
    const has = "tags ->> 'museum' is not null";
    for (const [q, less] of [
      [`select tags ->> 'museum' from pois where ${has}`, true],
      [`select tags ->> 'museum' m, count(*) from pois where ${has} group by 1`, true],
      ["select tags ->> 'museum' m, count(*) from pois group by 1", true],
      [`select distinct tags ->> 'museum' from pois where ${has}`, true],
      ["select distinct tags ->> 'museum' from pois", true],
      [`select count(*) from pois where ${has}`, true],
      ["select count(*) from pois where tags ->> 'museum' = 'local'", true],
      ["select count(*) from pois where tags ->> 'museum' = 'art'", true],
      ["select count(*) from pois where tags ->> 'museum' = 'none such'", true],
      ["select count(*) from pois where tags ->> 'nokey' is not null", true],
      [`select count(tags ->> 'museum'), max(tags ->> 'museum') from pois where ${has}`, true],
      [`select upper(tags ->> 'museum') from pois where ${has} and length(tags ->> 'museum') > 3`, false],
      // (Not by them: another tag's value, a row's own column, an or.)
      [`select tags ->> 'museum', tags ->> 'shop' from pois where ${has}`, false],
      [`select tags ->> 'museum', osm from pois where ${has}`, false],
      [`select tags ->> 'museum', tags from pois where ${has}`, false],
      [`select tags ->> 'museum', count(*) from pois where ${has} and tags ->> 'shop' = 'shoes' group by 1`, false],
      ["select tags ->> 'museum' from pois where tags ->> 'museum' = 'art' or tags ->> 'museum' = 'local'", false],
      [`select tags ->> 'museum', count(*) from pois where ${has} and lon < ${east - 0.1} group by 1`, false],
    ]) {
      const got = [];
      for (const z of [x, y]) {
        const db = await openSql({ goblin: z.url, names: `${z.url}/names`, cache: 0 });
        z.sent = 0;
        try { got.push([(await db.query(q)).rows.map((r) => JSON.stringify(r)).sort(), z.sent]); } finally { await db.close(); }
      }
      assert.deepEqual(got[0][0], got[1][0], q);
      if (less) assert.ok(got[0][1] < got[1][1] / 2, `${q}: ${got[0][1]} bytes, ${got[1][1]} by the rows`);
    }
  } finally { x.close(); y.close(); }
});

test("a road filed in the next tile: found where it crosses into a place, by its shape", async () => {
  const place = j(square(mid - 0.3, up - 0.05, 0.1)), road = "tags ->> 'highway' = 'motorway'";
  assert.deepEqual(await ids(wide, `${road} and intersects(shape, ${place})`), ["w19001"]);
  assert.deepEqual(await ids(wide, `${road} and within(geom, ${place})`), []);
  assert.deepEqual(await ids(wide, `${road} and intersects(shape, ${j(square(mid - 0.3, up + 0.2, 0.05))})`), []);
});

test("within: the records whose points are in a place, however it's shaped", async () => {
  // (Its cover's cells an edge only clips are read too, #1064. A big outline, of many points, and a small.)
  const nodes = records.filter((r) => r.t === "n" && r.tags.amenity === "bench"), [cx, cy] = [(west + east) / 2, (south + north) / 2];
  const inside = (ring, [x, y]) => { let odd = false; for (let i = 1; i < ring.length; i++) { const [p, q] = ring[i - 1], [c, d] = ring[i]; if (q > y !== d > y && x < ((c - p) * (y - q)) / (d - q) + p) odd = !odd; } return odd; };
  for (const n of [3, 5, 9, 9, 40, 3000]) {
    const ring = Array.from({ length: n }, (_, i) => { const r = 0.3 + 0.6 * rnd(), t = (i / n) * 2 * Math.PI; return [cx + r * Math.cos(t), cy + r * Math.sin(t)]; });
    ring.push(ring[0]);
    const place = j({ type: "Polygon", coordinates: [ring] }), got = await rows(wide, `select osm, lon, lat from pois where tags ->> 'amenity' = 'bench' and within(geom, ${place})`);
    // (By the points the build keeps, on its grid.)
    const all = await rows(wide, `select osm, lon, lat from pois where tags ->> 'amenity' = 'bench' and ${ALL}`);
    assert.equal(all.length, nodes.length);
    assert.deepEqual(got.map((r) => r[0]).sort(), all.filter(([, x, y]) => inside(ring, [x, y])).map((r) => r[0]).sort(), `${n} corners`);
    assert.ok(got.length > 50);
  }
});

test("nearest: something sparse, a long way off, found without reading all there is", async () => {
  const whole = await fresh((s) => s.query(`select count(*) from pois where ${ALL}`, { budget: 100 }));
  const q = `select osm, distance from nearest('highway=motorway', ${j(pt(west + 0.05, south + 0.05))}, 1, 300000)`;
  const got = await fresh((s) => s.query(q, { budget: 100 }));
  assert.equal(got.rows[0]?.[0], "w19001");
  assert.ok(got.requests < 500 && got.bytes < whole.bytes, `${got.requests} requests, ${got.bytes} bytes`);
  // (Asked again: from what was read.)
  await rows(wide, q);
  const again = await wide.query(q, { budget: 100 });
  assert.deepEqual([again.rows, again.bytes], [got.rows, 0]);
});

test("a node, a way and a relation of one number: three rows, their names, members and parents", async () => {
  assert.deepEqual(await rows(one, "select osm, name from pois where osm in ('n7', 'w7', 'r7') order by osm"), [["n7", odd[0].tags.name], ["r7", null], ["w7", "King Street"]]);
  assert.deepEqual(await ids(one, `tags ->> 'highway' in ('bus_stop', 'primary', 'path') and ${HERE}`), ["n7", "r7", "w7"]);
  assert.deepEqual(JSON.parse((await rows(one, "select members from pois where osm = 'r7'"))[0][0]).map((m) => [m.osm, m.role || ""]), [["w7", ""], ["n7", "stop"]]);
  assert.ok((await rows(one, "select parents from pois where osm in ('n7', 'w7')")).every(([p]) => JSON.stringify(JSON.parse(p)).includes("r7")));
  // (A tag that's not its; a place it's not in.)
  assert.deepEqual(await ids(one, "osm = 'w7' and tags ->> 'amenity' = 'cafe'"), []);
  assert.deepEqual(await ids(one, "osm = 'w7' and lon between -81.4 and -81.3 and lat between 43.2 and 43.3"), []);
});

test("one with no shape of its own: none, nor an area; intersects goes by its point", async () => {
  const [[shape, area, x]] = await rows(one, "select shape, area(shape), lon from pois where osm = 'w9'");
  assert.deepEqual([shape, area], [null, null]);
  assert.ok(Math.abs(x + 80.45) < 1e-5);
  const at = (d) => `tags ->> 'building' = 'yes' and intersects(shape, ${j(square(-80.46 + d, 43.44, 0.02))})`;
  assert.deepEqual([await ids(one, at(0)), await ids(one, at(0.1))], [["w9"], []]);
});

test("a part of a ;-list: whole parts, spaces round them or not; = is exact", async () => {
  const cheesy = ["n40", "n41", "n42", "n43"];
  for (const at of ["1", HERE]) {
    assert.deepEqual(await ids(one, `has_tag(tags, 'vending~cheese') and ${at}`), cheesy, at);
    assert.deepEqual(await ids(one, `has_tag(tags, 'vending=cheese') and ${at}`), ["n40"]);
    assert.deepEqual(await ids(one, `has_tag(tags, 'brand~Cheese') and ${at}`), ["n50"]);
    assert.deepEqual(await ids(one, `has_tag(tags, 'vending~cheese') and has_tag(tags, 'vending=milk;cheese') and ${at}`), ["n41"]);
    assert.deepEqual(await ids(one, `has_tag(tags, 'vending~cheese') and has_tag(tags, 'vending=drinks') and ${at}`), []);
  }
});

test("tag tests that mean something else than they look: as SQLite's", async () => {
  for (const cond of [
    "tags ->> 'shop' = 'deli' collate nocase", "'deli' = tags ->> 'shop' collate nocase", "tags ->> 'shop' = 'de' || 'li'", "'de' || 'li' = tags ->> 'shop'", "tags ->> 'n' = '5'", "tags ->> 'n' + 0 = 5",
    "tags ->> '$.shop.x' = 'deli'", "tags -> 'shop' = '\"deli\"'", "tags -> 'shop' = 'deli'", "tags ->> 'shop' is not null = 0", "tags ->> 'shop' is null", "tags ->> 'shop' is not 'deli'", "1 = (tags ->> 'shop' = 'deli')",
    "tags ->> 'a b' = 'x'", "tags ->> '$.\"a b\"' = 'x'", "json_extract(tags, '$.shop', '$.n') is not null", "case when tags ->> 'shop' = 'deli' then 1 end", "tags ->> 'shop' = 'deli' and name is null",
  ]) await same(`select osm from pois where ${cond} and ${HERE} order by osm`, false);
  // (But a number, which SQLite takes and no tag is, #1392.)
  await assert.rejects(ids(one, `tags ->> 'n' = 5 and ${HERE}`), /use tags ->> 'n' = '5'$/);
  assert.equal((await ids(one, `tags ->> 'shop' = 'deli' collate nocase and ${HERE}`)).length, 2);
  await same(`with a as materialized (select osm from pois where tags ->> 'amenity' in ('fast_food', 'vending_machine') and ${HERE}), b as materialized (select osm from pois where tags ->> 'shop' in ('deli', 'bakery') and ${HERE}) select * from a union all select * from b order by 1`);
});

test("tag_is: as SQLite's ->>, whatever's in the text", async () => {
  const texts = ['{"amenity":"cafe"}', '{"note":"shop here","amenity":"cafe"}', '{"name":"amenity"}', '{"\\u0073hop":"bakery"}', '{"a\\"b":"x"}', '{"shop":null}', "{}", '{"oneway":"yes"}'];
  for (const t of texts) for (const x of ["shop=bakery", "shop", "amenity=cafe", "amenity", 'a"b=x', 'a"b', "oneway=yes", "oneway=no", "name=amenity"]) {
    const [k, v] = x.split("="), params = { t, x, v: v ?? "" };
    const [[got, want]] = await rows(one, `select tag_is(:t, :x), ${v == null ? `:v is null or json_extract(:t, '$."${k.replace('"', '\\"')}"') is not null` : `json_extract(:t, '$."${k.replace('"', '\\"')}"') = :v`}`, params);
    assert.equal(got, want, `${t} ${x}`);
  }
});

test("osm_summary: the first of the keys that say what a thing is, whatever their order", async () => {
  for (const [t, want] of [[{ type: "route_master", route_master: "bus" }, "route_master=bus"], [{ route_master: "bus", amenity: "bus_station" }, "amenity=bus_station"], [{ wheelchair: "yes", building: "yes", amenity: "cafe" }, "amenity=cafe"], [{ building: "yes", shop: "bakery" }, "shop=bakery"], [{ note: "x" }, null]])
    assert.deepEqual(await rows(one, "select osm_summary(:t)", { t: JSON.stringify(t) }), [[want]]);
});

test("joins by a name or an id, each row's: as SQLite's, the inner table downloaded once", async () => {
  const k = HERE.replace(/\bl(on|at)/g, "k.l$1"), w = HERE.replace(/\bl(on|at)/g, "w.l$1");
  const F = `k.tags ->> 'amenity' = 'fast_food' and ${k}`, HW = `has_tag(w.tags, 'highway') and ${w}`;
  for (const q of [
    `select k.name from pois k where ${F} and not exists (select 1 from pois w where ${HW} and w.name = k.name) order by 1`,
    `select k.osm, (select count(*) from pois w where w.tags ->> 'highway' = 'residential' and ${w} and w.name = k.name) from pois k where ${F} order by 1`,
    `select k.osm, exists (select 1 from pois w where w.tags ->> 'highway' = 'tertiary' and ${w} and w.osm = 'w' || (cast(substr(k.osm, 2) as int) + 1000)) from pois k where ${F} order by 1`,
    `select k.osm, count(w.osm) from pois k left join pois w on w.tags ->> 'highway' = 'tertiary' and w.lon between k.lon - 0.001 and k.lon + 0.001 and w.lat between k.lat - 0.002 and k.lat + 0.002 where ${F} group by k.osm order by 1`,
    `select k.osm from pois k where k.tags ->> 'highway' = 'tertiary' and ${k} and not exists (select 1 from pois w where w.tags ->> 'highway' = 'tertiary' and ${w} and w.name = k.name and w.osm <> k.osm) order by 1`,
    `with h(osm, v) as (values ('w2001', 'residential'), ('w2003', null)) select h.osm, w.osm from h, pois w where w.tags ->> 'highway' = h.v and ${w} and w.osm = h.osm`,
  ]) await same(q);
  const asked = b.asked.length;
  await rows(one, `select count(*) from pois k join pois w on ${HW} and w.name = k.name where ${F}`);
  assert.ok(b.asked.length - asked < 10, `${b.asked.length - asked} requests`);
});

test("features by their ids: found in the blocks read for other rows, not by the index of ids (#1256)", async () => {
  const COLS = "w.osm, w.name, w.tags, w.lon, w.lat, w.shape, w.members, w.parents, w.edited, w.version, area(w.shape)";
  const by = (sql, ids) => rows(sql, `select ${COLS} from json_each(:ids) m join pois w on w.osm = m.value`, { ids: JSON.stringify(ids) });
  const some = records.filter((r) => r.tags.natural === "water").map(osm).filter((_, i) => i % 6 === 0), more = [...some, "w999999999", "n999999999"];
  const index = (from) => a.asked.slice(from).filter((f) => /\/ways\.\d+\.bin/.test(f)).length;
  const want = await fresh(async (sql) => { const from = a.asked.length, got = await by(sql, more); assert.ok(index(from) > 0); return got; });
  assert.deepEqual(want.map((r) => r[0]).sort(), [...some].sort());
  await fresh(async (sql) => {
    await rows(sql, `select count(*), sum(area(shape)) from pois where tags ->> 'natural' = 'water'`);
    const from = a.asked.length;
    assert.deepEqual(await by(sql, some), want);
    assert.equal(index(from), 0);
  });
});

test("a relation's members: looked up together, only those of the role asked for; for a limit, a few (#1256); where they are, by the relation (#1316)", () => {
  const module = new WebAssembly.Module(readFileSync(new URL("../js/sqlwasm/furfle_sql.wasm", import.meta.url)));
  // (before: as a build without members.bin.)
  const open = (before = false) => {
    const reads = { trips: 0, files: new Set(), bytes: 0 };
    const read = (f) => { const all = readFileSync(join(a.dir, f)); if (f !== "index.json" || !before) return all; const { members, ...index } = JSON.parse(all); assert.ok(members); return Buffer.from(JSON.stringify(index)); };
    const engine = openEngine(module, (wants) => { reads.trips++; return wants.map(([f, at, n]) => { const all = read(f), got = n == null ? all : all.subarray(at, at + n); reads.files.add(f.split(".")[0]); reads.bytes += got.length; return got; }); });
    return { reads, ask: (sql) => engine.query(sql).rows };
  };
  const of = (role, end = "") => `with r as materialized (select members from pois where osm = 'r50') select w.osm, w.tags, w.shape from r, json_each(r.members) m join pois w on w.osm = m.value ->> 'osm' where m.value ->> 'role' = '${role}' ${end}`;
  const trips = {};
  for (const before of [true, false]) {
    const all = open(before), got = all.ask(of(""));
    assert.deepEqual(got.map((r) => r[0]), lakes.map(osm));
    assert.ok(all.reads.trips < 60, `${all.reads.trips} trips for ${lakes.length} members`);
    assert.ok(!all.reads.files.has("nodes"), "no stop looked up");
    assert.deepEqual([all.reads.files.has("ways"), all.reads.files.has("members")], [before, !before]);
    trips[before] = all.reads.trips;
    const some = open(before);
    assert.deepEqual(some.ask(of("", "limit 5")), got.slice(0, 5));
    assert.ok(some.reads.bytes < all.reads.bytes / 2, `${some.reads.bytes} of ${all.reads.bytes} bytes`);
    // (By a list of them, the same: by the ids' index.)
    const ids = lakes.map((r) => `'${osm(r)}'`).join(), listed = open(before);
    assert.deepEqual(listed.ask(`select osm, tags, shape from pois where osm in (${ids}, 'w999999')`).sort(), [...got].sort());
    assert.ok(listed.reads.trips < 60, `${listed.reads.trips} trips`);
  }
  assert.ok(trips[false] < trips[true] / 2, `${trips[false]} trips, ${trips[true]} before`);
  // (Every relation's, those there's none of too.)
  const every = "select r.osm, m.key, m.value ->> 'osm', w.osm, w.tags from pois r, json_each(r.members) m left join pois w on w.osm = m.value ->> 'osm' where r.osm like 'r%' order by 1, 2";
  const got = open().ask(every);
  assert.deepEqual(got, open(true).ask(every));
  assert.ok(got.some((r) => r[3] === null) && got.every((r) => r[3] === null || r[3] === r[2]));
});

// (SQLite may read an or a side at a time, each without what within, intersects or has_tag ask: #1133.)
test("an or beside a place: each side keeps the place and the tag; as SQLite's", async () => {
  const P = j(square(-80.51, 43.39, 0.02)), Q = j(square(-80.495, 43.39, 0.03)), IN = `within(geom, ${P})`, MEETS = `intersects(shape, ${P})`, road = "tags ->> 'highway' = 'residential'";
  const sides = ["name = 'St 4' or name = 'St 5'", "name = 'St 4' or osm = 'w2010'", "name = 'St 4' and tags ->> 'highway' = 'tertiary' or name = 'St 7' and has_tag(tags, 'highway')", `name = 'St 4' or name = 'St 25' and within(geom, ${Q})`, "name = 'St 4' or lat > 43.402 and lat < 43.4035"];
  for (const or of sides) for (const at of [IN, MEETS, `${IN} and ${MEETS}`, `${IN} and within(geom, ${Q})`]) for (const tag of ["", ` and ${road}`, " and has_tag(tags, 'highway')"]) {
    await same(`select osm from pois where ${at}${tag} and (${or}) order by osm`, false);
    await same(`select osm from pois where (${or}) and ${at}${tag} order by osm`, !at.includes("and"));
  }
  await same(`select a.osm, b.osm from pois a join pois b on within(b.geom, ${P}) and b.${road} and (b.name = a.name or b.name = 'St 4') where a.tags ->> 'amenity' = 'fast_food' and within(a.geom, ${P}) order by 1, 2`);
  assert.deepEqual(await rows(one, "select osm from pois where within(geom, :p) and (name = 'St 4' and has_tag(tags, 'amenity') or name = 'King Street' and has_tag(tags, 'highway')) order by 1", { p: JSON.stringify(square(-80.51, 43.39, 0.06)) }), [["n1002"], ["w7"]]);
  // (A copy's own tags and place, asked in a select of pois: not the outer row's.)
  for (const w of ["tags ->> 'highway' in ('residential', 'path')", `within(geom, ${Q}) and (name = 'St 4' or name = 'St 5' and has_tag(tags, 'highway'))`]) {
    const got = await rows(one, `with p as materialized (select osm, name, tags, geom from pois where has_tag(tags, 'highway') and ${HERE}) select tags ->> 'highway', (select count(*) from p where ${w}), (select count(*) from p where +(${w})) from pois where tags ->> 'highway' in ('residential', 'tertiary') and ${HERE} group by 1`);
    assert.equal(got.length, 2);
    for (const [k, n, want] of got) assert.ok(n === want && n > 0, `${k}: ${n}, not ${want}: ${w}`);
  }
  // (The place kept: no more is read for two kinds in it than it all.)
  const read = (q) => fresh(async (s) => { const from = a.asked.length; await rows(s, q); return a.asked.length - from; });
  const spot = j(square(west + 0.1, south + 0.1, 0.05));
  assert.ok(await read(`select osm from pois where within(geom, ${spot}) and (tags ->> 'amenity' = 'cafe' and name = 'x' or tags ->> 'highway' = 'service' and name = 'y')`) <= await read(`select osm from pois where within(geom, ${spot}) and tags ->> 'amenity' in ('cafe', 'x')`) + 4);
});

// (A shape's points are to 7 places, a feature's own box isn't: that one's edge is a hair off.)
test("intersects: one that only touches a shape's end is found, as when the two are compared", async () => {
  await fresh(async (s) => {
    const roads = await rows(s, `select osm, shape from pois where tags ->> 'highway' = 'service' and ${ALL} order by osm limit 60`);
    const missed = [];
    for (const [id, shape] of roads) {
      const c = JSON.parse(shape).coordinates;
      for (const [[x, y], dx, dy] of [[c[0], -0.01, -0.01], [c.at(-1), 0.01, 0.01], [c.at(-1), 0.01, 0]]) {
        const from = j(line([x, y], [x + dx, y + dy]));
        for (const tag of ["", "tags ->> 'highway' = 'service' and "]) if (!(await rows(s, `select osm from pois where ${tag}intersects(shape, ${from})`)).some(([o]) => o === id)) missed.push(`${id} ${tag}`);
      }
    }
    assert.deepEqual([roads.length, missed], [60, []]);
  });
});

// Every kind of shape against every other: by a check of its own, edge by edge.
test("intersects and distance: every kind of shape against every other, either way round", async () => {
  const p = () => [+(rnd() * 10).toFixed(2), +(rnd() * 10).toFixed(2)], ps = (n) => Array.from({ length: n }, p);
  const ring = (cx, cy, r, n) => { const c = Array.from({ length: n }, (_, i) => { const t = (i / n) * 2 * Math.PI, d = r * (0.5 + rnd()); return [+(cx + d * Math.cos(t)).toFixed(2), +(cy + d * Math.sin(t)).toFixed(2)]; }); return [...c, c[0]]; };
  const make = [() => pt(...p()), () => ({ type: "MultiPoint", coordinates: ps(2) }), () => line(...ps(2 + Math.floor(rnd() * 4))), () => ({ type: "MultiLineString", coordinates: [ps(3), ps(2)] }), () => ({ type: "Polygon", coordinates: [ring(5, 5, 2 + rnd() * 3, 12), ring(5, 5, 0.4, 6)] }), () => ({ type: "MultiPolygon", coordinates: [[ring(3, 3, 1 + rnd(), 9)], [ring(7, 7, 1 + rnd(), 9)]] }), () => ({ type: "GeometryCollection", geometries: [pt(...p()), line(...ps(3))] })];
  const shapes = Array.from({ length: 56 }, (_, i) => make[i % 7]());
  const lines = (g) => ({ Point: () => [[g.coordinates]], MultiPoint: () => g.coordinates.map((c) => [c]), LineString: () => [g.coordinates], MultiLineString: () => g.coordinates, Polygon: () => g.coordinates, MultiPolygon: () => g.coordinates.flat(), GeometryCollection: () => g.geometries.flatMap(lines) })[g.type]();
  const areas = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
  const has = (rings, [x, y]) => { let odd = false; for (const r of rings) for (let i = 1; i < r.length; i++) { const [q, s] = r[i - 1], [c, d] = r[i]; if (s > y !== d > y && x < ((c - q) * (y - s)) / (d - s) + q) odd = !odd; } return odd; };
  const cross = (o, q, s) => Math.sign((q[0] - o[0]) * (s[1] - o[1]) - (q[1] - o[1]) * (s[0] - o[0]));
  const meet = (q, s, c, d) => cross(q, s, c) * cross(q, s, d) < 0 && cross(c, d, q) * cross(c, d, s) < 0;
  const edges = (g) => lines(g).flatMap((l) => l.slice(1).map((c, i) => [l[i], c]));
  const want = (g, h) => edges(g).some(([q, s]) => edges(h).some(([c, d]) => meet(q, s, c, d))) || areas(g).some((r) => lines(h).some((l) => has(r, l[0]))) || areas(h).some((r) => lines(g).some((l) => has(r, l[0])));
  const got = await rows(one, `with s(i, g) as (values ${shapes.map((g, i) => `(${i}, ${j(g)})`).join(", ")}) select a.i, b.i, intersects(a.g, b.g), distance(a.g, b.g), dwithin(a.g, b.g, 1) from s a, s b where a.i <> b.i`);
  assert.equal(got.length, 56 * 55);
  let yes = 0;
  for (const [x, y, is, d, near] of got) {
    const w = want(shapes[x], shapes[y]), said = JSON.stringify([shapes[x], shapes[y]]);
    assert.equal(!!is, w, said);
    assert.equal(d === 0, w, `${d}: ${said}`);
    if (d === 0 || d > 2) assert.equal(!!near, w, said);
    yes += w;
  }
  assert.ok(yes > 300 && yes < 2700, String(yes));
});

test("intersects: a place that's a circle, a line, a collection, or inside it all", async () => {
  const sq = square(0, 0, 1), is = async (g, place) => (await rows(one, `select intersects(${j(g)}, ${place})`))[0][0];
  const round = square(-1, -1, 3), circle = `around(${j(pt(0, 0))}, 1000)`, road = j(line([0, -1], [0, 1])), both = j({ type: "GeometryCollection", geometries: [sq, line([5, -1], [5, 1])] });
  for (const [g, place, want] of [
    [round, j(sq), 1], [sq, j(round), 1], [line([-1, 0.5], [0.5, 2]), j(sq), 0], [pt(1, 0.5), j(sq), 1], [pt(1, 1), j(pt(1, 1)), 1],
    [line([-0.1, 0], [0.1, 0]), circle, 1], [line([-0.1, 0.1], [0.1, 0.1]), circle, 0], [line([-1, 0], [1, 0]), road, 1], [line([-1, 2], [1, 2]), road, 0],
    [line([-1, 0.5], [2, 0.5]), both, 1], [line([4, 0], [6, 0]), both, 1], [line([4, 2], [6, 2]), both, 0],
  ]) assert.equal(await is(g, place), want, `${JSON.stringify(g)} ${place}`);
  assert.deepEqual(await rows(one, `select within(${j(pt(0.5, 0.5))}, ${both}), within(${j(pt(3, 0.5))}, ${both})`), [[1, 0]]);
});

test("hull, collect, centroid and road_length: what's left of their cases", async () => {
  const get = async (e) => { const [[v]] = await rows(one, `select ${e}`); return typeof v === "string" ? JSON.parse(v) : v; };
  const of = (...gs) => `(select collect(column1) from (values ${gs.map((g) => `(${g === null || typeof g === "string" ? (g === null ? "null" : `'${g}'`) : j(g)})`).join(", ")}))`;
  const L = { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 0]]] };
  const holed = { type: "Polygon", coordinates: [square(0, 0, 4).coordinates[0], square(1, 1, 1).coordinates[0]] };
  assert.deepEqual(await get(`hull(${j(L)})`), { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 1], [1, 2], [0, 2], [0, 0]]] });
  assert.deepEqual(await get(`hull(${of(L, pt(0.5, 0.5))})`), await get(`hull(${j(L)})`));
  assert.deepEqual(await get(`hull(${j(holed)})`), square(0, 0, 4));
  assert.deepEqual(await get(`hull(${j({ type: "MultiPoint", coordinates: [[0, 0], [1, 1], [2, 2], [1, 1]] })})`), line([0, 0], [2, 2]));
  assert.deepEqual(await get(`hull(${j(pt(3, 4))})`), pt(3, 4));
  assert.equal((await get(of(L, holed))).type, "MultiPolygon");
  assert.equal(await get(of(null, "nope")), null);
  assert.deepEqual(await get(`centroid(${j(line([-0.01, 0.005], [0.02, 0.005]))})`), pt(0.005, 0.005));
  assert.deepEqual(await get(`centroid(${j({ type: "MultiPoint", coordinates: [[0, 0], [2, 4]] })})`), pt(1, 2));
  assert.equal(await get(`area(${j(line([0, 0], [1, 1]))})`), 0);
  // (Metres east at the equator. Two ways end to end; a stretch divided after one that isn't;
  // one line drawn both ways; two streets a block apart, both.)
  const m = 1 / 111320, way = (y, x0, x1) => line([x0 * m, y * m], [x1 * m, y * m]);
  const km = await get(`line_length(${j(way(0, 0, 1000))})`);
  for (const [gs, want] of [[[way(0, 0, 500), way(0, 500, 1000)], 1], [[way(0, 1000, 2000), way(20, 2000, 1000)], 1], [[way(0, 0, 1000), way(0, 1000, 2000), way(20, 2000, 1000)], 2], [[way(0, 0, 1000), way(0, 1000, 0)], 1], [[way(0, 0, 1000), way(100, 0, 1000)], 2]]) {
    const got = await get(`road_length(${of(...gs)})`);
    assert.ok(Math.abs(got - want * km) < 2, `${got}, not ${want} km: ${JSON.stringify(gs)}`);
  }
});

test("a shape function in a CTE, a group, a join, an order: the shape's own", async () => {
  const W = `tags ->> 'highway' in ('tertiary', 'primary') and ${HERE}`;
  for (const q of [
    `select shape ->> '$.type' t, sum(line_length(shape)), max(line_length(shape)) from pois where ${W} group by t order by t`,
    `with r as (select osm, line_length(shape) m from pois where ${W}) select r.osm, r.m, shape from r join (select 1 as shape) order by 1`,
    `select a.osm, line_length(a.shape) + line_length(b.shape) from pois a join pois b on b.osm = a.osm and b.tags ->> 'highway' is not null and ${HERE.replace(/\bl(on|at)/g, "b.l$1")} where a.tags ->> 'highway' = 'tertiary' and ${HERE.replace(/\bl(on|at)/g, "a.l$1")} order by 1`,
    `select tags ->> 'highway' h, hull(collect(shape)), road_length(collect(shape)) from (select * from pois where ${W} order by osm) group by h order by h`,
  ]) await same(q);
  assert.deepEqual(await rows(one, "select line_length(x'0102'), area('x'), centroid(null), hull('{}')"), [[null, null, null, null]]);
});

test("addresses, names and crossings: two things at one address, what's missing said", async () => {
  const addr = (id, number, street, x, y, more = {}) => ({ t: "n", id, tags: { "addr:housenumber": number, "addr:street": street, "addr:city": "Kitchener", ...more }, p: [x, y] });
  const road = (id, name, a, b) => ({ t: "w", id, tags: { highway: "residential", name }, g: line(a, b) });
  const town = [
    addr(1, "35", "Dekay Street", -80.51, 43.46, { building: "house" }), addr(2, "35", "Dekay Street", -80.51005, 43.46, { entrance: "main" }), addr(3, "404;406", "King Street", -80.5, 43.45), addr(4, "54-56", "Queen Street", -80.49, 43.44),
    addr(5, "2", "NorthLake Drive", -80.495, 43.442),
    { t: "n", id: 9, tags: { amenity: "library", name: "Library Hotel Library Bar" }, p: [-80.5, 43.44] }, { t: "n", id: 10, tags: { amenity: "library", name: "Library Hotel Library Bar" }, p: [-80.49, 43.45] },
    { t: "n", id: 11, tags: { amenity: "cafe", name: "Tim's", old_name: "Tim Classic", alt_name: "Timothy" }, p: [-80.5, 43.445] },
    road(20, "King Street East", [-80.5, 43.4], [-80.5, 43.41]), road(21, "Weber Street East", [-80.51, 43.41], [-80.5, 43.41]), road(22, "Albert Street", [-80.51, 43.4], [-80.5, 43.4]),
    // A river: its ways, with its relation's wikidata as a river's ways often have, and its relation (#1296).
    ...[[-80.45, -80.44], [-80.44, -80.43]].map(([a, b], i) => ({ t: "w", id: 30 + i, tags: { waterway: "river", name: "Moon River", wikidata: "Q935811" }, g: line([a, 43.5], [b, 43.5]) })),
    { t: "r", id: 30, tags: { type: "waterway", waterway: "river", name: "Moon River", wikidata: "Q935811" }, p: [-80.4401, 43.5], g: line([-80.45, 43.5], [-80.43, 43.5]) },
  ];
  const build = await served([{ tip: 1, zoom: 8, bbox: box, records: town }], { names: { bbox: [-80.6, 43.3, -80.3, 43.6], crossings: [[-80.5, 43.41, "King Street East", "Weber Street East"], [-80.5, 43.4, "King Street East", "Albert Street"]] } });
  const s = await openSql({ goblin: build.url, names: `${build.url}/names`, cache: 0 }), IN = "lon between -80.6 and -80.3 and lat between 43.3 and 43.6";
  try {
    for (const [q, want] of [
      // (Two things at one address, each with its own tags.)
      ["select osm, address, tags ->> 'building', tags ->> 'entrance' from pois where address match '35 dekay st' order by osm", [["n1", "35 Dekay Street, Kitchener", "house", null], ["n2", "35 Dekay Street, Kitchener", null, "main"]]],
      // (Its words, however written: "drive" is "dr", "st" "street".)
      ["select osm, address from pois where address match 'northlake dr'", [["n5", "2 NorthLake Drive, Kitchener"]]],
      ["select count(*) from pois where address match '2 northlake drive kitchener'", [[1]]],
      ["select osm from pois where address match '406 king'", [["n3"]]],
      ["select osm from pois where address match '54 queen st'", [["n4"]]],
      ["select count(*) from pois where address match 'kitchener'", [[5]]],
      ["select osm from pois where name match 'library' order by 1", [["n10"], ["n9"]]],
      ["select count(*) from pois where name match 'library bar'", [[2]]],
      // (A river's relation, not lost to its ways: #1296.)
      ["select osm from pois where name = 'Moon River' and osm like 'r%'", [["r30"]]],
      ["select osm from pois where name match 'moon river' order by 1", [["r30"], ["w30"], ["w31"]]],
      // (Its other names' words: any_name's, not name's.)
      ["select osm, alt_name, old_name from pois where any_name match 'timothy'", [["n11", "Timothy", "Tim Classic"]]],
      ["select osm from pois where any_name match 'tim classic'", [["n11"]]],
      ["select osm from pois where name match 'classic'", []],
      ["select a, b from crossings where a like 'king%' order by b", [["King Street East", "Albert Street"], ["King Street East", "Weber Street East"]]],
      ["select a, b from crossings where b like 'king%' order by a", [["Albert Street", "King Street East"], ["Weber Street East", "King Street East"]]],
      ["select a, b from crossings where a like 'weber%' and b like 'king%'", [["Weber Street East", "King Street East"]]],
      ["select count(*) from crossings where a like 'weber%' and b like 'albert%'", [[0]]],
    ]) assert.deepEqual((await s.query(q)).rows, want, q);
  } finally { await s.close(); build.close(); }
});

test("osm_id: an id is its own, in small letters; a shape, a circle and null: null", async () => {
  assert.deepEqual(await rows(one, `select osm_id('R9483390'), osm_id(' w12 '), osm_id(${j(square(0, 0, 1))}), osm_id(around(${j(pt(0, 0))}, 5)), osm_id(null)`), [["r9483390", "w12", null, null, null]]);
  assert.deepEqual(await ids(one, "osm = osm_id('W7')"), ["w7"]);
});
