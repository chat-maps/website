// The map as a SQL query (js/core/tosql.js): each layer's select finds what the map's own
// test (js/core/filters.js layerFilter) finds, run in SQLite over a stand-in pois table
// (a row a feature has for each of its tags, as js/sql/tables.js has it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { prepareCatalog } from "../js/core/catalog.js";
import { layerFilter } from "../js/core/filters.js";
import { specToSql, sqlLink } from "../js/core/tosql.js";

const catalog = prepareCatalog(JSON.parse(readFileSync(new URL("../data/catalog.json", import.meta.url), "utf8")));
const concept = (id) => { const c = catalog.byId.get(id); return { id: "L1", label: c.name, tags: c.tags, also: c.also, not: c.not, types: "nwr", style: { color: "#16a34a", width: 2, visible: true } }; };

// Features: [osm, tags].
const FEATURES = [
  ["n1", { amenity: "cafe", name: "Café" }],
  ["n2", { amenity: "fast_food", cuisine: "donut;coffee_shop", name: "Dunkin'" }],
  ["n3", { amenity: "fast_food", cuisine: "burger" }],
  ["w4", { highway: "path", "mtb:scale": "2" }],
  ["w5", { highway: "path" }],
  ["w6", { highway: "track", mtb: "yes", bicycle: "private" }],
  ["w7", { leisure: "sports_centre", sport: "swimming;fitness", name: "Y" }],
  ["w8", { leisure: "sports_centre", sport: "fitness", name: "Gym" }],
  ["w9", { leisure: "swimming_pool", access: "private" }],
  ["w10", { leisure: "swimming_pool", operator: "City" }],
  ["w11", { highway: "residential", cycleway: "lane" }],
  ["w12", { highway: "cycleway" }],
  ["w13", { highway: "residential", "cycleway:right": "track" }],
  ["w14", { natural: "water", water: "reservoir" }],
  ["w15", { landuse: "reservoir" }],
  ["w16", { natural: "water", water: "lake" }],
  ["w17", { highway: "residential", maxspeed: "30" }],
  ["w18", { highway: "residential", maxspeed: "50" }],
];

function pois() {
  const db = new DatabaseSync(":memory:");
  db.exec("create table pois (kind, name, osm, tags, shape, geom, lon, lat)");
  const ins = db.prepare("insert into pois values (?, ?, ?, ?, '{}', '{}', 0, 0)");
  for (const [osm, tags] of FEATURES) for (const [k, v] of Object.entries(tags)) ins.run(`${k}=${v}`, tags.name ?? null, osm, JSON.stringify(tags));
  db.function("within", { varargs: true }, () => 1);
  return db;
}
const found = (db, sql) => db.prepare(sql.replace(/:viewport/g, "'box'")).all().map((r) => r.osm).sort();
const byMap = (layer) => { const f = layerFilter(layer); return FEATURES.filter(([osm, tags]) => f(tags, { n: "node", w: "way", r: "relation" }[osm[0]], +osm.slice(1))).map(([osm]) => osm).sort(); };

for (const id of ["x/cafes", "x/mtb-trails", "x/swimming-pools", "x/cycleways", "x/reservoirs"]) {
  test(`${id}: the query finds what the map does`, () => {
    const layer = concept(id);
    const { sql } = specToSql({ title: "t", places: [], layers: [layer] }, { view: [-80.6, 43.4, -80.4, 43.5] });
    const want = byMap(layer);
    assert.ok(want.length > 0, "the fixture has some");
    assert.deepEqual(found(pois(), sql), want);
  });
}

test("numbers compared, and features clicked away left out", () => {
  const layer = { id: "L1", label: "Slow streets", tags: { highway: "residential", maxspeed: "<=40" }, types: "nwr", exclude: [], style: { color: "red", visible: true } };
  assert.deepEqual(found(pois(), specToSql({ places: [], layers: [layer] }).sql), ["w17"]);
  const streets = { ...layer, tags: { highway: "residential" }, exclude: [{ ref: "way/11" }] };
  assert.deepEqual(found(pois(), specToSql({ places: [], layers: [streets] }).sql), ["w13", "w17", "w18"]);
});

test("each place its own select; a map without places, its view", () => {
  const layer = concept("x/cafes");
  const one = specToSql({ places: [{ osm: "r2062153", name: "Kitchener" }, { osm: "n5", name: "Elmira", bbox: [-80.6, 43.58, -80.54, 43.61] }], layers: [layer] });
  assert.match(one.sql, /within\(geom, 'r2062153'\)/);
  assert.match(one.sql, /lon between -80\.6 and -80\.54 and lat between 43\.58 and 43\.61/);
  assert.equal(one.viewport, null);
  const view = specToSql({ places: [], layers: [layer] }, { view: [-80.123456, 43.4, -80.4, 43.5] });
  assert.match(view.sql, /within\(geom, :viewport\)/);
  assert.equal(view.viewport, "-80.12346,43.4,-80.4,43.5");
  assert.match(sqlLink({ places: [], layers: [layer] }, "https://www.furfle.com/map", { view: [1, 2, 3, 4] }), /^https:\/\/www\.furfle\.com\/sql\.html#sql=.*&%3Aviewport=1%2C2%2C3%2C4&budget=25&from=map$/);
});

test("what a query can't say is listed at the top", () => {
  const spec = { title: "Mine", places: [], pins: [{}], layers: [
    { id: "L1", label: "Income", tags: {}, source: { plugin: "census" }, style: {} },
    { ...concept("x/cafes"), where: [{ field: "hours.open", op: "set" }], style: { color: "brown", visible: true, colorBy: "hours.open" } },
    { ...concept("x/reservoirs"), style: { visible: false } },
    { ...concept("x/groceries") },
  ] };
  const { sql, left } = specToSql(spec);
  assert.deepEqual(left, ["Income: its features aren't OSM's (census)", "Cafes: its filters (hours.open)", "Cafes: coloured by hours.open", "Reservoirs: hidden on the map", "Groceries: shop=convenience + brand:wikidata=@grocery-brands", "the map's pins (1)"].map((s) => s.replace("Groceries", "Grocery stores")));
  assert.match(sql, /^-- Mine, from Chat Maps\n-- Not carried over:\n--   Income/);
  // (No layer left at all: a query that runs and says so.)
  assert.match(specToSql({ places: [], layers: [spec.layers[0]] }).sql, /select 1 where 0$/);
});
