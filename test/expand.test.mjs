import { test } from "node:test";
import assert from "node:assert/strict";
import { offerKind, selfKind, cutAreas, areaCandidates, cutThings, offers, completedBy, findCandidates, placeCache, withoutNested, boxArea } from "../js/map/core/expand.js";

const box = ([w, s, e, n]) => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
const place = (osm, name, b) => ({ osm, name, bbox: b, area: boxArea(b), geometry: box(b) });
// A route's part outside the area, from the outline at x=0 east to `to`.
const out = (id, to, props = {}) => ({ type: "Feature", properties: { "@type": "relation", "@id": id, _outside: true, ...props }, geometry: { type: "MultiLineString", coordinates: [[[0, 0.005], [to, 0.005]]] } });
const inside = (id) => ({ type: "Feature", properties: { "@type": "relation", "@id": id }, geometry: { type: "LineString", coordinates: [[-0.01, 0.005], [0, 0.005]] } });

test("what's offered depends on what's cut: ski areas for runs and lifts, neighbours for routes, nothing for plain ways", () => {
  assert.equal(offerKind({ tags: { "piste:type": "downhill" } }), "winter_sports");
  assert.equal(offerKind({ tags: { aerialway: ["chair_lift"] } }), "winter_sports");
  assert.equal(offerKind({ tags: { type: "route", route: "bus" } }), "admin");
  assert.equal(offerKind({ tags: { highway: "cycleway" } }), null);
});

test("a layer of ski areas offers the cut ski areas themselves; other layers don't", () => {
  assert.equal(selfKind({ tags: { landuse: "winter_sports" } }), "winter_sports");
  assert.equal(selfKind({ tags: { landuse: ["winter_sports"] } }), "winter_sports");
  assert.equal(selfKind({ tags: { landuse: ["winter_sports", "grass"] } }), null);
  assert.equal(selfKind({ tags: { "piste:type": "downhill" } }), null); // runs: the ski areas around them
  assert.equal(selfKind({ tags: { landuse: "winter_sports", name: "~." } }), null);
});

test("a ski area reaching past the area is offered whole, one is enough; nested in a bigger one, both offered, bigger first", () => {
  const area = [box([0, 0, 0.1, 0.1])];
  const ski = (id, name, b, type = "way") => ({ type: "Feature", properties: { "@type": type, "@id": id, name }, geometry: box(b) });
  const fc = { features: [
    ski(1, "Inside", [0.02, 0.02, 0.05, 0.05]),
    ski(2, "Espace Liberté", [0.05, 0.05, 0.15, 0.09]),
    ski(3, "Les Portes du Soleil", [0.04, 0.04, 0.3, 0.095], "relation"),
    ski(4, "Shares the edge", [0.06, 0, 0.1, 0.03]),
    ski(5, undefined, [0.08, 0.08, 0.2, 0.2]),
  ] };
  const things = cutAreas(fc, area);
  assert.deepEqual([...things.keys()].sort(), ["relation/3", "way/2", "way/5"]);
  const cands = areaCandidates(things, "winter_sports");
  assert.deepEqual(cands.map((c) => c.osm).sort(), ["r3", "w2"]); // unnamed: nothing to call it
  const o = offers(things, cands, { min: 1 });
  assert.deepEqual(o.map((c) => [c.name, c.completes.length]), [["Les Portes du Soleil", 2], ["Espace Liberté", 1]]);
  assert.deepEqual(offers(things, cands, { min: 1, have: ["r3"] }).map((c) => c.name), ["Espace Liberté"]);
  assert.deepEqual(offers(things, cands.map((c) => ({ ...c, tooBig: c.osm === "r3" })), { min: 1 }).map((c) => c.name), ["Espace Liberté"]);
});

test("cut things: only parts outside the area; a run in pieces is one thing; points keep off the outline", () => {
  const things = cutThings({ features: [inside(1), out(1, 0.02), out(2, 0.01, { _joined: " j7 " }), out(3, 0.01, { _joined: " j7 " })] });
  assert.deepEqual([...things.keys()].sort(), ["j7", "relation/1"]);
  const xs = things.get("relation/1").points.map((p) => p[0]);
  assert.ok(Math.min(...xs) > 0.0003, "no point on the outline"); // 40 m in
  assert.ok(Math.max(...xs) < 0.02);
});

test("a neighbour is offered for the cut things it alone makes whole, at least 3; an intercity route never counts", () => {
  const waterloo = place("r1", "Waterloo", [0, 0, 0.05, 0.01]);
  const puslinch = place("r2", "Puslinch", [0.05, 0, 0.5, 0.01]);
  const things = cutThings({ features: [out(1, 0.02), out(2, 0.03), out(3, 0.04), out(4, 0.3)] }); // 4: on to Guelph
  const o = offers(things, [waterloo, puslinch]);
  assert.deepEqual(o.map((c) => [c.name, c.completes.length]), [["Waterloo", 3]]);
  assert.deepEqual(offers(things, [waterloo], { min: 4 }), []);
  assert.deepEqual(offers(things, [waterloo], { have: ["r1"] }), []);
  assert.deepEqual(offers(things, [waterloo], { declined: ["r1"] }), []);
  assert.deepEqual(offers(things, [{ ...waterloo, tooBig: true }]), []);
  assert.deepEqual(completedBy(things, [waterloo, puslinch]).sort(), ["relation/1", "relation/2", "relation/3", "relation/4"]);
});

test("a bigger ski area is offered only if it makes more whole than the smaller one inside it", () => {
  const liberte = place("r1", "Espace Liberté", [0, 0, 0.05, 0.01]);
  const portes = place("r2", "Les Portes du Soleil", [0, -0.1, 0.3, 0.1]);
  const near = cutThings({ features: [out(1, 0.02), out(2, 0.03), out(3, 0.04)] });
  assert.deepEqual(offers(near, [portes, liberte]).map((c) => c.name), ["Espace Liberté"]);
  const far = cutThings({ features: [out(1, 0.02), out(2, 0.03), out(3, 0.04), out(4, 0.2), out(5, 0.25)] });
  assert.deepEqual(offers(far, [portes, liberte]).map((c) => [c.name, c.completes.length]), [["Les Portes du Soleil", 5], ["Espace Liberté", 3]]);
});

test("places are looked up as few times as can be: not again inside one found", async () => {
  const waterloo = { type: "Feature", properties: { "@type": "relation", "@id": 1, name: "Waterloo" }, geometry: box([0, 0, 0.05, 0.01]) };
  const way = { type: "Feature", properties: { "@type": "way", "@id": 9, name: "A ski area as a way" }, geometry: box([0, 0, 0.05, 0.01]) };
  const node = { type: "Feature", properties: { "@type": "node", "@id": 1, name: "A point" }, geometry: { type: "Point", coordinates: [0.02, 0.005] } };
  const things = cutThings({ features: [out(1, 0.02), out(2, 0.03), out(3, 0.04), out(4, 0.3)] });
  const asked = [];
  const found = await findCandidates(things, async (p) => { asked.push(p); return p[0] < 0.05 ? [waterloo, way, node] : []; }, { kind: "admin", parallel: 1 });
  // Relations and ways (Whistler Blackcomb is a way), as the place index names them; not points.
  assert.deepEqual(found.map((c) => [c.osm, c.name]), [["r1", "Waterloo"], ["w9", "A ski area as a way"]]);
  assert.ok(asked.filter((p) => p[0] < 0.05).length === 1, "Waterloo looked up once");
  assert.ok(asked.length <= 40);
});

test("places are looked up a few at a time, at points apart, and a second layer reuses what the first found", async () => {
  const waterloo = { type: "Feature", properties: { "@type": "relation", "@id": 1, name: "Waterloo" }, geometry: box([0, 0, 0.05, 0.01]) };
  const things = cutThings({ features: [out(1, 0.02), out(2, 0.03), out(3, 0.04), out(4, 0.3)] });
  let running = 0, most = 0;
  const cells = [];
  const at = async (p) => {
    cells.push(Math.round(p[0] / 0.01));
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return p[0] < 0.05 ? [waterloo] : [];
  };
  const cache = placeCache();
  const first = await findCandidates(things, at, { kind: "admin", cache });
  assert.deepEqual(first.map((c) => c.name), ["Waterloo"]);
  assert.ok(most > 1 && most <= 4, `at most 4 at once (${most})`);
  const n = cells.length;
  assert.ok(n <= 40);
  const second = await findCandidates(cutThings({ features: [out(5, 0.02), out(6, 0.3)] }), at, { kind: "admin", cache });
  assert.deepEqual(second.map((c) => c.name), ["Waterloo"]);
  assert.equal(cells.length, n, "no new lookups");
  // Another layer cut elsewhere in Waterloo (other cells): no lookup there either.
  const shifted = { ...out(7, 0.045), geometry: { type: "MultiLineString", coordinates: [[[0.035, 0.008], [0.045, 0.008]]] } };
  const third = await findCandidates(cutThings({ features: [shifted] }), at, { kind: "admin", cache });
  assert.deepEqual(third.map((c) => c.name), ["Waterloo"]);
  assert.equal(cells.length, n, "none in a place found before");
});

test("ticking a ski area and a bigger one around it adds only the bigger one", () => {
  const liberte = place("r1", "Espace Liberté", [0, 0, 0.05, 0.01]);
  const portes = place("r2", "Les Portes du Soleil", [0, -0.1, 0.3, 0.01]); // sharing an edge
  const avoriaz = place("r3", "Avoriaz", [-0.2, 0, -0.1, 0.01]);
  assert.deepEqual(withoutNested([liberte, portes, avoriaz]).map((c) => c.name), ["Les Portes du Soleil", "Avoriaz"]);
  assert.deepEqual(withoutNested([liberte]).map((c) => c.name), ["Espace Liberté"]);
});
