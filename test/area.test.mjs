import { test } from "node:test";
import assert from "node:assert/strict";
import { boxPolygon, unionBox, inArea, featureInArea, clipToArea, outsideArea, areaOutline, splitLine, insideOnly, markSplits, takeSplits } from "../js/shared/area.js";

const f = (geometry) => ({ type: "Feature", properties: {}, geometry });
// The area: a 10×10 square with a 2×2 hole in the middle.
const area = [{ type: "Polygon", coordinates: [boxPolygon([0, 0, 10, 10]).coordinates[0], boxPolygon([4, 4, 6, 6]).coordinates[0]] }];

test("boxes", () => {
  assert.deepEqual(unionBox([[0, 0, 1, 1], [-1, 0.5, 0.5, 3]]), [-1, 0, 1, 3]);
  assert.equal(boxPolygon([0, 0, 1, 1]).coordinates[0].length, 5);
});

test("points and holes", () => {
  assert.ok(inArea([1, 1], area));
  assert.ok(!inArea([5, 5], area), "in the hole");
  assert.ok(!inArea([11, 1], area));
  assert.ok(inArea([12, 1], [...area, { type: "MultiPolygon", coordinates: [boxPolygon([11, 0, 13, 2]).coordinates] }]));
});

test("lines count when any vertex is inside", () => {
  assert.ok(featureInArea(f({ type: "LineString", coordinates: [[-5, 1], [1, 1]] }), area));
  assert.ok(!featureInArea(f({ type: "LineString", coordinates: [[-5, 1], [-1, 1]] }), area));
});

test("polygons: inside, neighbours, and big ones covering part of the area", () => {
  const poly = (b) => f(boxPolygon(b));
  assert.ok(featureInArea(poly([1, 1, 3, 3]), area), "district inside");
  assert.ok(!featureInArea(poly([10, 0, 20, 10]), area), "neighbour sharing a border");
  assert.ok(!featureInArea(poly([9.9, 0, 20, 10]), area), "neighbour overlapping a sliver");
  assert.ok(featureInArea(poly([5, -50, 60, 50]), area), "big district taking in half the area");
});

test("shapes in parts are judged whole: a big district with an island inside the area isn't in it", () => {
  const parts = (...boxes) => f({ type: "MultiPolygon", coordinates: boxes.map((b) => boxPolygon(b).coordinates) });
  assert.ok(!featureInArea(parts([30, 30, 60, 60], [1, 1, 1.5, 1.5]), area), "big part far away, island inside");
  assert.ok(featureInArea(parts([1, 1, 3, 3], [30, 30, 30.5, 30.5]), area), "big part inside, islet outside");
  assert.ok(featureInArea(parts([1, 1, 2, 2], [7, 7, 8, 8]), area), "all parts inside");
  assert.ok(featureInArea(parts([5, -50, 60, 50], [70, 70, 71, 71]), area), "a part covering half the area");
});

test("clipToArea keeps the collection's other fields", () => {
  const fc = { type: "FeatureCollection", x: 1, features: [f({ type: "Point", coordinates: [1, 1] }), f({ type: "Point", coordinates: [20, 1] })] };
  const out = clipToArea(fc, area);
  assert.equal(out.x, 1);
  assert.equal(out.features.length, 1);
});

test("outsideArea is the world with the area's outlines cut out", () => {
  const two = [boxPolygon([0, 0, 1, 1]), { type: "MultiPolygon", coordinates: [boxPolygon([2, 2, 3, 3]).coordinates, boxPolygon([4, 4, 5, 5]).coordinates] }];
  const out = outsideArea(two);
  assert.equal(out.coordinates.length, 1); // one polygon: the world…
  assert.equal(out.coordinates[0].length, 4); // …with three holes
  assert.ok(inArea([10, 10], [out]));
  assert.ok(!inArea([0.5, 0.5], [out]));
  assert.ok(!inArea([4.5, 4.5], [out]));
});

test("splitLine cuts a line where it crosses the area's outline, holes included", () => {
  assert.deepEqual(splitLine([[-5, 1], [5, 1]], area), { inside: [[[0, 1], [5, 1]]], outside: [[[-5, 1], [0, 1]]] });
  // Across the hole at 4..6.
  assert.deepEqual(splitLine([[2, 5], [8, 5]], area), { inside: [[[2, 5], [4, 5]], [[6, 5], [8, 5]]], outside: [[[4, 5], [6, 5]]] });
  assert.deepEqual(splitLine([[1, 1], [2, 2], [3, 1]], area), { inside: [[[1, 1], [2, 2], [3, 1]]], outside: [] });
});

test("clipToArea keeps a line's part outside the area as a separate _outside feature", () => {
  const line = { type: "Feature", properties: { name: "Route 7" }, geometry: { type: "LineString", coordinates: [[-5, 1], [5, 1]] } };
  const out = clipToArea({ type: "FeatureCollection", features: [line] }, area);
  assert.equal(out.features.length, 2);
  assert.deepEqual(out.features.map((x) => x.properties), [{ name: "Route 7" }, { name: "Route 7", _outside: true }]);
  assert.deepEqual(insideOnly(out).features[0].geometry, { type: "MultiLineString", coordinates: [[[0, 1], [5, 1]]] });
});

test("inArea: the banded index gives the same answers as testing every edge", () => {
  // A jagged ring (many edges, like a city outline) with a hole, plus a second part.
  const star = (cx, cy, r, n) => { const ring = []; for (let i = 0; i <= n; i++) { const a = (i / n) * 2 * Math.PI, rr = r * (i % 2 ? 0.55 : 1) * (1 + 0.1 * Math.sin(7 * a)); ring.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); } ring[n] = ring[0]; return ring; };
  const outer = star(0, 0, 1, 400), hole = star(0, 0, 0.2, 40).reverse(), other = star(3, 0, 0.5, 60);
  const area = [{ type: "MultiPolygon", coordinates: [[outer, hole], [other]] }];
  const inRing = ([x, y], ring) => { let inside = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
  const slow = (p) => (inRing(p, outer) && !inRing(p, hole)) || inRing(p, other);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let inside = 0;
  for (let i = 0; i < 20000; i++) {
    const p = [rnd() * 5 - 1.5, rnd() * 3 - 1.5];
    assert.equal(inArea(p, area), slow(p), JSON.stringify(p));
    inside += slow(p);
  }
  assert.ok(inside > 2000); // the test points do land inside
});

test("splitLine cuts at every crossing of a many-edged outline, the same as testing every edge", () => {
  // A jagged star (400 edges) with a square hole, and lines across it.
  const star = [];
  for (let i = 0; i < 400; i++) { const a = (i / 400) * 2 * Math.PI, r = 1 + 0.3 * Math.sin(i * 1.7); star.push([r * Math.cos(a), r * Math.sin(a)]); }
  star.push(star[0]);
  const hole = [[-0.2, -0.2], [-0.2, 0.2], [0.2, 0.2], [0.2, -0.2], [-0.2, -0.2]];
  const area = [{ type: "Polygon", coordinates: [star, hole] }];
  // Every edge, the slow way: the crossings along p→q.
  const crossings = (p, q) => {
    let n = 0;
    for (const ring of [star, hole]) for (let j = 1; j < ring.length; j++) {
      const [a, b] = [ring[j - 1], ring[j]];
      const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]];
      const d = r[0] * s[1] - r[1] * s[0];
      if (d === 0) continue;
      const t = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / d, u = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / d;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) n++;
    }
    return n;
  };
  for (const line of [[[-2, 0.05], [2, 0.05]], [[0.01, -2], [0.03, 2]], [[-1.5, -1.5], [1.5, 1.4]], [[-2, 0.9], [0, 0.9], [0, -0.9], [2, -0.9]]]) {
    const { inside, outside } = splitLine(line, area);
    const cuts = line.slice(1).reduce((n, q, i) => n + crossings(line[i], q), 0);
    assert.equal(inside.length + outside.length, cuts + 1, JSON.stringify(line));
    assert.ok(inside.every((l) => inArea(l[Math.floor(l.length / 2)], area) || l.length === 2));
  }
});

test("places that overlap (a ski area over its town) make one outline, and one hole in what's dimmed", () => {
  const town = boxPolygon([0, 0, 2, 2]);
  const skiArea = boxPolygon([1, 1, 4, 3]);
  const outline = areaOutline([town, skiArea]);
  assert.equal(outline.coordinates.length, 1, "one polygon");
  assert.equal(outline.coordinates[0].length, 1, "no ring inside it");
  const out = outsideArea([town, skiArea]);
  assert.equal(out.coordinates.length, 1);
  assert.equal(out.coordinates[0].length, 2, "the world and one hole");
  for (const p of [[0.5, 0.5], [1.5, 1.5], [3.5, 2.5]]) assert.ok(!inArea(p, [out]), `${p} isn't dimmed`);
  assert.ok(inArea([3.5, 0.5], [out]));
});

test("outsideArea without cutting: parts apart, a lake in one, and an island in the lake", () => {
  const lake = { type: "Polygon", coordinates: [boxPolygon([0, 0, 10, 10]).coordinates[0], boxPolygon([2, 2, 8, 8]).coordinates[0]] };
  const apart = { type: "Polygon", coordinates: boxPolygon([20, 0, 22, 2]).coordinates };
  const island = { type: "Polygon", coordinates: boxPolygon([4, 4, 6, 6]).coordinates };
  for (const [name, area, inside, outside] of [
    ["apart", [lake, apart], [[1, 1], [21, 1]], [[5, 5], [15, 5], [-1, -1]]],
    ["an island in its lake", [lake, apart, island], [[1, 1], [21, 1], [5, 5]], [[3, 3], [15, 5]]],
  ]) {
    const out = [outsideArea(area)];
    for (const p of inside) assert.equal(inArea(p, out), false, `${name}: ${p} is in the area`);
    for (const p of outside) assert.equal(inArea(p, out), true, `${name}: ${p} is outside it`);
  }
});

test("lines split where they're read (#1145): the same clip, or worked out again", () => {
  const line = (id, coords) => ({ type: "Feature", properties: { "@type": "way", "@id": id }, geometry: { type: "LineString", coordinates: coords } });
  const layer = () => [line(1, [[1, 1], [3, 1]]), line(2, [[1, 2], [12, 2]]), line(3, [[-5, 5], [5, 5], [15, 5]]), f({ type: "Point", coordinates: [2, 2] })];
  const fc = (features) => ({ type: "FeatureCollection", features, inArea: true });
  const want = clipToArea(fc(layer()), area);
  // As the worker sends them: split there, cloned across, the splits taken off.
  const sent = structuredClone(markSplits(layer(), area));
  assert.ok(sent.some((x) => x._split));
  takeSplits(sent, area);
  assert.ok(!sent.some((x) => "_split" in x));
  assert.deepEqual(clipToArea(fc(sent), area), want);
  // A plugin's shape for one, and another area: theirs, not the splits.
  const reshaped = structuredClone(markSplits(layer(), area));
  takeSplits(reshaped, area);
  reshaped[1] = { ...reshaped[1], geometry: { type: "LineString", coordinates: [[1, 2], [3, 2]] } };
  assert.equal(clipToArea(fc(reshaped), area).features.filter((x) => x.properties["@id"] === 2).length, 1);
  const other = [{ type: "Polygon", coordinates: boxPolygon([0, 0, 2, 10]).coordinates }];
  assert.deepEqual(clipToArea(fc(sent), other), clipToArea(fc(layer()), other));
});
