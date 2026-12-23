// pois' shape as whole numbers, shape_bin (#814, js/sql/shapebin.js): the shape it's made
// from; the shape functions' answers from it, the same as from GeoJSON; and which queries
// are asked of it (js/sql/shapesql.js). The tables over a fake reader.
import test from "node:test";
import assert from "node:assert/strict";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
globalThis.onmessage = null; // (reader.js is a worker: it sets its own)
const { installTables } = await import("../js/sql/tables.js");
const { neat, toBin, fromBin, lineLengthOf } = await import("../js/sql/shapebin.js");
const { shapesAsBin, asRun } = await import("../js/sql/shapesql.js");
const geo = await import("../js/sql/geometry.js");

const ring = (x, y, d) => [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
const line = (...coordinates) => ({ type: "LineString", coordinates });
const SHAPES = {
  point: { type: "Point", coordinates: [-80.40511073554241, 43.46350642515682] },
  line: line([-80.51234567890123, 43.41], [-80.5, 43.42000000000001], [-80.49, 43.425]),
  "a line through the place, no point in it": line([-80.7, 43.45], [-80.2, 43.46]),
  "a line past it, their boxes meeting": line([-80.7, 43.5], [-80.5, 43.7]),
  "a line far away": line([-81.5, 43.5], [-81.4, 43.7]),
  polygon: { type: "Polygon", coordinates: [ring(-80.5, 43.4, 0.02), ring(-80.495, 43.405, 0.005)] },
  "an area round the place": { type: "Polygon", coordinates: [ring(-81, 43, 1)] },
  points: { type: "MultiPoint", coordinates: [[-80.5, 43.4], [-80.4, 43.5]] },
  lines: { type: "MultiLineString", coordinates: [[[-80.5, 43.4], [-80.4, 43.5]], [[-80.45, 43.4], [-80.44, 43.41], [-80.43, 43.4]]] },
  polygons: { type: "MultiPolygon", coordinates: [[ring(-80.5, 43.4, 0.02), ring(-80.495, 43.405, 0.005)], [ring(-80.4, 43.4, 0.01)]] },
  collection: { type: "GeometryCollection", geometries: [line([-80.5, 43.4], [-80.4, 43.5]), { type: "Polygon", coordinates: [ring(-80.5, 43.4, 0.01)] }, { type: "Point", coordinates: [-80.5, 43.4] }] },
};

test("shape_bin: each type back as it was, to 7 decimals", () => {
  for (const [k, g] of Object.entries(SHAPES)) assert.deepEqual(fromBin(toBin(g)), neat(g), k);
  assert.equal(toBin(null), null);
  assert.equal(fromBin(new Int32Array([1, 2, 3])), null);
  assert.equal(JSON.stringify(neat(SHAPES.point)), '{"type":"Point","coordinates":[-80.4051107,43.4635064]}');
});

test("shape_bin: a line's length, to the bit", () => {
  const b = toBin(SHAPES.line);
  assert.equal(lineLengthOf(b, 0, b.length), geo.length(neat(SHAPES.line)));
  const p = toBin(SHAPES.polygon);
  assert.equal(lineLengthOf(p, 0, p.length), null);
});

const PLACE = { type: "Polygon", coordinates: [ring(-80.6, 43.3, 0.3)] };
const feats = Object.entries(SHAPES).map(([name, g], i) => ({ osm: `w${i}`, name, kind: i % 2 ? "highway=primary" : "highway=service", x: -80.45, y: 43.45, g }));
// (No shape of its own: none, only its point.)
feats.push({ osm: "w99", name: "none", kind: "highway=service", x: -80.45, y: 43.45, g: null });
const enc = new TextEncoder(), asked = [];
const scans = [];
const sqlite3 = await sqlite3InitModule({ print: () => {}, printErr: () => {} });
const db = new sqlite3.oo1.DB(":memory:");
installTables(sqlite3, db, (q) => {
  if (q.place) return { outline: { geometry: PLACE, label: q.place } };
  asked.push(q.fields);
  const rows = feats.filter((f) => q.rules.some((r) => r.highway === "*" || [].concat(r.highway).includes(f.kind.slice(8))) && f.x >= q.bbox[0] - 1 && f.x <= q.bbox[2] + 1);
  const cols = {}, text = {};
  let bin = null;
  for (const f of q.fields) {
    if (f === "x" || f === "y") { cols[f] = Int32Array.from(rows, (r) => Math.round(r[f] * 1e7)); continue; }
    if (f === "shape_bin") {
      const each = rows.map((r) => (r.g ? [...toBin(r.g)] : [])), starts = new Int32Array(rows.length + 1);
      each.forEach((b, i) => (starts[i + 1] = starts[i] + b.length));
      bin = { starts, ints: Int32Array.from(each.flat()) };
      continue;
    }
    const vals = rows.map((r) => (f === "shape" ? (r.g ? JSON.stringify(neat(r.g)) : "") : String(r[f] ?? "")));
    cols[f] = vals;
    const bytes = enc.encode(vals.join("\u0001")), starts = new Int32Array(rows.length + 1);
    for (let k = 0, i = 1; k < bytes.length; k++) if (bytes[k] === 1) starts[i++] = k + 1;
    starts[rows.length] = bytes.length + 1;
    text[f] = { bytes, starts };
  }
  return { n: rows.length, cols, text, bin, areas: 1, read: 1, unit: "box", done: true, scan: null };
}, scans);
const run = (sql) => { scans.length = asked.length = 0; return db.exec({ sql, rowMode: "array", returnValue: "resultRows" }); };

const HERE = "has_tag(tags, 'highway') and within(geom, 'K')";
// Each: a query, and whether it needs GeoJSON still.
const SAME = {
  "each function": [`select name, line_length(shape), road_length(shape), area(shape), centroid(shape), json_extract(shape, '$.type') from pois where ${HERE} order by name`],
  "intersects, a name": [`select name from pois where has_tag(tags, 'highway') and intersects(shape, 'K') order by 1`],
  "intersects, a circle": [`select name from pois where has_tag(tags, 'highway') and intersects(shape, around('{"type":"Point","coordinates":[-80.5,43.41]}', 900)) order by 1`],
  "intersects, a line": [`select name from pois where has_tag(tags, 'highway') and intersects(shape, '{"type":"LineString","coordinates":[[-80.5,43.3],[-80.5,43.6]]}') order by 1`],
  "intersects, in the select": [`select name, intersects(shape, 'K') from pois where ${HERE} order by 1`],
  "grouped and sorted": [`select json_extract(shape, '$.type') t, sum(line_length(shape)), max(line_length(shape)), name from pois where ${HERE} group by t order by t`],
  "the last row's, after the read": [`select max(line_length(p.shape)), json_extract(p.shape, '$.type') from pois p where ${HERE.replace(/\(geom|\(tags/g, (m) => `(p.${m.slice(1)}`)}`],
  "a CTE": [`with r as (select osm, line_length(shape) as m from pois where ${HERE}) select r.osm, r.m, shape from r join (select 1 as shape) order by 1`],
  "a join": [`select a.osm, b.osm, line_length(a.shape) + line_length(b.shape) from pois a join pois as b on b.osm = a.osm and has_tag(b.tags, 'highway') and within(b.geom, 'K') where has_tag(a.tags, 'highway') and within(a.geom, 'K') order by 1, 2`],
  "with its text too": [`select shape, line_length(shape) from pois where ${HERE} order by osm`, true],
  "hull": [`select name, hull(shape) from pois where ${HERE} order by name`],
  // (#833: collect of shape_bin, one shape_bin, in each function that takes it.)
  "collect, in each function": [`select hull(collect(shape)), area(collect(shape)), road_length(collect(shape)), line_length(collect(shape)), centroid(collect(shape)) from pois where ${HERE}`],
  "collect, grouped": [`select json_extract(shape, '$.type') t, hull(collect(shape)), area(collect(p.shape)) from pois p where ${HERE.replace("(geom", "(p.geom")} group by t order by t`],
};
for (const [label, [sql, text]] of Object.entries(SAME)) test(`shape_bin: ${label}: the same answer as from GeoJSON`, () => {
  const bin = shapesAsBin(sql);
  assert.notEqual(bin, sql);
  const want = run(sql);
  assert.ok(want.length);
  assert.deepEqual(run(bin), want);
  assert.ok(asked.some((f) => f.includes("shape_bin")));
  assert.equal(asked.some((f) => f.includes("shape")), !!text);
  assert.deepEqual(run(bin), want); // (again)
});

test("shape_bin: which rows intersects() keeps, as geometry.js has it (none: by its point)", () => {
  const want = feats.filter((f) => !f.g || geo.intersects(neat(f.g), PLACE)).map((f) => f.name).sort();
  assert.ok(want.includes("a line through the place, no point in it") && !want.includes("a line past it, their boxes meeting") && want.includes("an area round the place"));
  assert.deepEqual(run(SAME["intersects, a name"][0]).flat(), want);
});

test("shape_bin: out of a temporary table (its bytes anywhere), and a blob that isn't one", () => {
  const sql = `select sum(line_length(b)), group_concat(shape_type(b)) from (select 'x' || name as a, shape_bin as b from pois where ${HERE} order by a)`;
  const [[m, types]] = run(sql);
  assert.equal(m, run(`select sum(m) from (select line_length(shape) m from pois where ${HERE} order by 'x' || name)`)[0][0]);
  assert.equal(types.split(",").length, feats.length - 1);
  assert.deepEqual(run("select line_length(x'0102'), area(x'01020304050607080910'), shape_type('x'), line_length(null), shape_type(null)"), [[null, null, null, null, null]]);
});

test("shape_bin: not in select *", () => assert.ok(!db.prepare("select * from pois").getColumnNames().includes("shape_bin")));

test("shapesAsBin: a name's own, quotes, case and comments; its other columns left", () => {
  const as = (a, b) => assert.equal(shapesAsBin(a), b);
  as("select LINE_LENGTH( p.\"shape\" ) from pois AS p", "select LINE_LENGTH( p.shape_bin ) from pois AS p");
  as("select line_length(pois.Shape), shape from pois -- line_length(shape)", "select line_length(pois.shape_bin), shape from pois -- line_length(shape)");
  as("select json_extract(shape, '$.type') from names n, pois", "select shape_type(shape_bin) from names n, pois");
  as("select hull(collect(shape)), road_length( collect( p.shape ) ) from pois p", "select hull(collect(shape_bin)), road_length( collect( p.shape_bin ) ) from pois p");
  as("select (select sum(area(shape)) from pois where 1) from names union select line_length(shape) from pois", "select (select sum(area(shape_bin)) from pois where 1) from names union select line_length(shape_bin) from pois");
});

test("shapesAsBin: left as it is where shape could be another's, or its text is wanted", () => {
  for (const q of [
    "select shape from pois",
    "select line_length(shape || '') from pois",
    "select json_extract(shape, '$.coordinates') from pois",
    "select intersects(outline('K'), shape) from pois",
    "with r as (select shape from pois) select line_length(shape) from r",
    "with r as (select shape from pois) select line_length(r.shape) from r",
    "select line_length(p.shape) from (select shape from pois) p",
    "select line_length(p.shape) from pois q, (select shape from pois p) p",
    "select line_length(n.shape) from pois p, nearest('a=b', p.geom) n",
    "with pois as (select 1 as shape) select line_length(shape) from pois",
    "with pois(shape) as (select 1) select line_length(shape) from pois",
    "select line_length(shape) from pois join r using (shape)",
    "select line_length(shape) from pois; select 1",
    "select \"line_length(shape)\" from (select line_length(shape) from pois)",
    "select 'line_length(shape)' from pois",
    // (collect on its own: drawn, GeoJSON; in intersects, or of more than shape: as it was.)
    "select collect(shape) from pois",
    "select intersects(collect(shape), 'K') from pois",
    "select hull(collect(shape) || '') from pois",
  ]) assert.equal(shapesAsBin(q), q, q);
});

test("asRun: a query's columns by the names they had; one that doesn't compile, as it was", () => {
  assert.deepEqual(asRun(db, `select line_length(shape), osm from pois where ${HERE}`).names, ["line_length(shape)", "osm"]);
  for (const q of ["select osm from pois", "select line_length(shape), nope from pois"]) assert.deepEqual(asRun(db, q), { sql: q });
});
