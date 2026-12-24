// SPDX-License-Identifier: AGPL-3.0-only
// Which of a crowded layer's dots show at which zoom (js/map/core/thin.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { thin, thins, MANY, ALL_FROM } from "../js/map/core/thin.js";

const rand = (() => { let s = 7; return () => (s = (s * 48271) % 2147483647) / 2147483647; })();
const f = (id, geometry, more = {}) => ({ type: "Feature", properties: { "@type": "node", "@id": id, ...more }, geometry });
const point = (id, x, y) => f(id, { type: "Point", coordinates: [x, y] });
const square = (id, x, y, d) => f(id, { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const from = (x) => x.properties._from ?? 0;
const at = ({ geometry: { coordinates: [x, y] } }, zoom) => { const s = Math.sin((y * Math.PI) / 180), k = 512 * 2 ** zoom; return [((x + 180) / 360) * k, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * k]; };

test("thin: at each zoom, no two dots shown nearly on top of one another, and none left out that isn't", () => {
  // (Half of them in a city, half all over.)
  const features = Array.from({ length: 3000 }, (_, i) => (i % 2 ? point(i, 6 + 8 * rand(), 48 + 6 * rand()) : point(i, 7 + 0.3 * rand(), 51 + 0.2 * rand())));
  thin({ features });
  for (const zoom of [5, 7, 9, 12]) {
    const px = features.map((x) => at(x, zoom)), shown = px.filter((_, i) => from(features[i]) <= zoom), hidden = px.filter((_, i) => from(features[i]) > zoom);
    const near = ([x, y], but) => shown.some((o) => o !== but && Math.hypot(o[0] - x, o[1] - y) < 2.2);
    assert.ok(shown.every((p) => !near(p, p)), `zoom ${zoom}: two too close`);
    assert.ok(hidden.every((p) => near(p)), `zoom ${zoom}: one left out with room for it`);
    assert.ok(zoom > 9 || hidden.length > 0);
  }
  assert.ok(features.every((x) => from(x) <= ALL_FROM)); // (all of them, zoomed in)
  const was = features.map(from);
  thin({ features });
  assert.deepEqual(features.map(from), was); // (the same each time)
});

test("thin: the biggest first; an area drawn as itself, a line and what's outside always", () => {
  const crowd = Array.from({ length: MANY }, (_, i) => point(i, 7 + 0.001 * rand(), 51 + 0.001 * rand()));
  const small = square(5001, 7.0005, 51.0005, 0.0002), big = square(5002, 7, 51, 2), far = point(5005, 12, 48);
  const line = f(5003, { type: "LineString", coordinates: [[7, 51], [7.001, 51]] }), outside = f(5004, { type: "Point", coordinates: [7, 51] }, { _outside: true });
  const none = f(5006, null);
  thin({ features: [...crowd, small, big, line, outside, far, none] });
  for (const x of [small, big, line, outside, far, none]) assert.equal(x.properties._from, undefined);
  assert.ok(crowd.every((x) => x.properties._from > 5));
});

test("thin: a layer of few things shows them all, and is as it was after a filter's taken off", () => {
  const features = Array.from({ length: MANY - 1 }, (_, i) => point(i, 7, 51));
  features[3].properties._from = 9; // (from when there were more)
  thin({ features });
  assert.ok(features.every((x) => !("_from" in x.properties)));
  const spots = Array.from({ length: MANY }, (_, i) => point(i, 7, 51)); // (all in one place)
  thin({ features: spots });
  assert.equal(spots.filter((x) => from(x) === 0).length, 1);
  assert.equal(spots.filter((x) => from(x) === ALL_FROM).length, MANY - 1);
});

test("thin: not where each dot's colour or number says something", () => {
  assert.ok(thins({ color: "#f00" }));
  for (const style of [{ colorBy: "cuisine" }, { dots: true }, { heat: "x" }, { shade: true }]) assert.ok(!thins(style));
});
