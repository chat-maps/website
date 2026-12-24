import { test } from "node:test";
import assert from "node:assert/strict";
import { mainBox, areaBox } from "../js/map/core/mainbox.js";
import MAIN from "../js/map/core/mainboxes.js";

// Tokyo's whole box, from the place index: to the Ogasawara islands.
const tokyo = { osm: "r1543125", name: "東京都", bbox: [135.85369, 20.21458, 154.20554, 35.89842] };

test("Tokyo is framed on its main land, not its islands", () => {
  const [w, s, e, n] = mainBox(tokyo);
  assert.ok(w > 138.5 && e < 140.5 && s > 35 && n < 36.5, `${[w, s, e, n]}`);
});

test("France is framed on metropolitan France and Corsica, not French Guiana too (#394)", () => {
  const france = { osm: "r2202162", name: "France", bbox: [-178.4, -50.2, 172.3, 51.3] };
  const [w, s, e, n] = mainBox(france);
  assert.ok(w > -6 && w < -5 && s > 41 && s < 41.4 && e > 9.5 && e < 10 && n > 51 && n < 51.2, `${[w, s, e, n]}`);
});

test("a place without a main box keeps its own", () => {
  const waterloo = { osm: "r2062154", bbox: [-80.62, 43.41, -80.46, 43.53] };
  assert.deepEqual(mainBox(waterloo), waterloo.bbox);
  assert.deepEqual(mainBox({ name: "here", bbox: [1, 2, 3, 4] }), [1, 2, 3, 4]);
});

test("the area's box joins the places' main boxes", () => {
  const south = { osm: "r1", bbox: [139.5, 35.2, 139.7, 35.4] }; // not in the list
  assert.equal(MAIN.r1, undefined);
  assert.deepEqual(areaBox([tokyo, south]), [...MAIN.r1543125.slice(0, 1), 35.2, ...MAIN.r1543125.slice(2)]);
});

test("every main box is a box within ±180", () => {
  for (const [osm, [w, s, e, n]] of Object.entries(MAIN)) {
    assert.match(osm, /^[rw]\d+$/);
    assert.ok(w >= -180 && e <= 180 && w < e && s < n && s >= -90 && n <= 90, `${osm}: ${[w, s, e, n]}`);
  }
});
