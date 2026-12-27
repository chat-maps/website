// The SQL page's layers by a CTE's name, layer_… (js/sqlpage/ctes.js): #1287.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { layerQueries } from "../js/sqlpage/ctes.js";
import { layerColors, PALETTE } from "../js/sqlpage/layers.js";
import { EXAMPLES } from "../js/sqlpage/examples.js";

const names = (sql) => layerQueries(sql).map((l) => l.name);
const rows = (sql, before = "") => { const db = new DatabaseSync(":memory:"); if (before) db.exec(before); return db.prepare(sql).all().map((r) => Object.values(r)); };

test("a layer_ CTE: its name, and its rows by themselves", () => {
  const sql = "with layer_river as (select 7 as a), dam as (select 1 as b)\nselect * from dam, layer_river";
  assert.deepEqual(layerQueries(sql), [{ name: "river", sql: "with layer_river as (select 7 as a), dam as (select 1 as b)\nselect * from layer_river" }]);
  assert.deepEqual(rows(layerQueries(sql)[0].sql), [[7]]);
});

test("one that reads others, before it, after it or itself: each has all it reads", () => {
  const sql = `with recursive n(i) as (values (1) union all select i + 1 from n where i < 3),
    layer_all as not materialized (select sum(i) from late), late as materialized (select i from n),
    "Layer_Grand ""River"" (east)" (x) as (select ')' || i from n) select 1;`;
  const got = layerQueries(sql);
  assert.deepEqual(got.map((l) => l.name), ["all", 'Grand "River" (east)']);
  assert.deepEqual(got.map((l) => rows(l.sql)), [[[6]], [[")1"], [")2"], [")3"]]]);
});

test("names: underscores as spaces, any case; layer_ alone, or within a name, isn't one", () => {
  assert.deepEqual(names("WITH LAYER_river_banks AS (SELECT 1), layer_ as (select 1), my_layer_x as (select 1), layers as (select 1), [layer_été] as (select 1) SELECT 1"), ["river banks", "été"]);
});

test("not in a comment, a string or a subquery; not a query that's cut short or gives no rows", () => {
  assert.deepEqual(names("-- with layer_a as (select 1)\nselect 'with layer_b as (select 1) select 1'"), []);
  assert.deepEqual(names("select * from (with layer_c as (select 1) select * from layer_c)"), []);
  assert.deepEqual(names("with x as (/* ) */ select ')' -- )\n), layer_d as (select 1) select 1"), ["d"]);
  for (const sql of ["", "with", "with layer_a", "with layer_a as", "with layer_a as (select 1", "with layer_a as (select 1)", "with layer_a as (select 1),", "with layer_a as (select 1) delete from t", "with recursive", "with 'a"]) assert.deepEqual(names(sql), [], sql);
  // (recursive, as a CTE's name.)
  assert.deepEqual(names("with recursive as (select 1), layer_a as (select 1) select 1"), ["a"]);
});

test("after another statement: that one too", () => {
  const [l] = layerQueries("create temp view v as select 5 as i;\nwith layer_v as (select i from v) select 1");
  const [make, ask] = l.sql.split(/(?<=;)/);
  assert.deepEqual(rows(ask, make), [[5]]);
});

test("no example has one by accident", () => {
  for (const e of EXAMPLES) if (!e.sql.includes("layer_")) assert.deepEqual(names(e.sql), [], e.label);
});

test("its colour: one not drawn already, or its own; its rows' layer column over its name", () => {
  const taken = [PALETTE[0], PALETTE[2]];
  assert.deepEqual(layerColors(["shape"], [["{}"], ["{}"]], { name: "river", taken }), { colors: [PALETTE[1], PALETTE[1]], legend: [{ name: "river", color: PALETTE[1] }] });
  assert.deepEqual(layerColors(["color"], [["teal"]], { name: "river", taken }).legend, [{ name: "river", color: "teal" }]);
  assert.deepEqual(layerColors(["layer"], [["a"], ["b"], [null]], { name: "river", taken }).legend.map((l) => [l.name, l.color]), [["a", PALETTE[1]], ["b", PALETTE[3]], ["river", PALETTE[4]]]);
});
