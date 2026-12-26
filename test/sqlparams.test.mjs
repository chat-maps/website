import { test } from "node:test";
import assert from "node:assert/strict";
import { paramsOf, strayParamsOf, valueOf, isViewport, viewportBox, viewportText, viewportOf, viewportShape, linkHashOf } from "../js/sqlpage/params.js";

test("paramsOf: each name once, in order; not in strings or comments; :place only, @place and $place stray", () => {
  const sql = "select * from t where a = :place and b = @n and c = :place -- :not\n and d = ':no' and e = $x /* :nor */ and f = :m";
  assert.deepEqual(paramsOf(sql), [":place", ":m"]);
  assert.deepEqual(strayParamsOf(sql), ["@n", "$x"]);
  assert.deepEqual(strayParamsOf("select '@no', \"$no\" -- @no"), []);
  assert.deepEqual(paramsOf("select '12:30', x::text"), []);
});

test("valueOf: numbers, text, empty as NULL", () => {
  assert.equal(valueOf("6"), 6);
  assert.equal(valueOf("-1.5"), -1.5);
  assert.equal(valueOf("Ontario"), "Ontario");
  assert.equal(valueOf("6a"), "6a");
  assert.equal(valueOf(""), null);
});

test(":viewport (#717): the map's view, as a box on the planet and a polygon for within()", () => {
  assert.ok(isViewport(":viewport"));
  assert.ok(!isViewport("@viewport") && !isViewport("$viewport") && !isViewport(":place") && !isViewport(":viewports"));
  assert.deepEqual(viewportBox([-80.5512345, 43.4, -80.4, 43.5]), [-80.55123, 43.4, -80.4, 43.5]);
  // (Zoomed out past one world: all of it; past the poles: the map's edge.)
  assert.deepEqual(viewportBox([-400, -89, 300, 89]), [-180, -85.05113, 180, 85.05113]);
  assert.deepEqual(viewportBox([170, 0, 190, 10]), [170, 0, 180, 10]);
  assert.equal(viewportText([8.34, 48.97, 8.46, 49.03]), "8.34,48.97,8.46,49.03");
  assert.deepEqual(viewportOf("8.34,48.97,8.46,49.03"), [8.34, 48.97, 8.46, 49.03]);
  assert.equal(viewportOf("8.46,48.97,8.34,49.03"), null);
  assert.equal(viewportOf("Kitchener"), null);
  assert.deepEqual(JSON.parse(viewportShape([8.34, 48.97, 8.46, 49.03])), { type: "Polygon", coordinates: [[[8.34, 48.97], [8.46, 48.97], [8.46, 49.03], [8.34, 49.03], [8.34, 48.97]]] });
});

test("a link's hash has nothing Markdown reads: * ( ) _ ~ ! ' and spaces as %-codes, and decodes the same", () => {
  const sql = "select * from pois where kind = 'amenity=cafe' and within(geom, :place) -- *mine* ~ok! a_b";
  const h = linkHashOf([["sql", sql], [":place", "Waterloo, Ontario"]]);
  assert.doesNotMatch(h, /[*()_~!' +]/);
  const back = new URLSearchParams(h.slice(1));
  assert.equal(back.get("sql"), sql);
  assert.equal(back.get(":place"), "Waterloo, Ontario");
});
