// Ski areas' runs and lifts, gathered onto them (js/plugins/skiarea).

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields } from "../js/plugins/index.js";
import { layerSummary, sortItems } from "../js/core/layerbar.js";
import { summarize } from "../js/core/featureinfo.js";
import { matchRules } from "../js/core/rules.js";
import { colourOf } from "../js/plugins/skiarea/index.js";

let id = 0;
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (geometry, tags, type = "way") => ({ type: "Feature", geometry, properties: { "@type": type, "@id": ++id, ...tags } });
const line = (pts, tags, type) => feature({ type: "LineString", coordinates: pts }, tags, type);
const osmOf = (all) => async (_, rules) => { const t = matchRules(rules); return all.filter((f) => t(f.properties)); };

// Châtel-ish (Europe: blue is easy, red intermediate); 0.01° of latitude ≈ 1.1 km.
const X = 6.8, Y = 46.25;
async function panel(areas, others) {
  const r = await enrichLayer(areas, { tags: { landuse: "winter_sports" } }, { bbox: [X - 0.1, Y - 0.1, X + 0.2, Y + 0.2], osm: osmOf(others) });
  const fields = fitFields(r.fields, r.features);
  return { fields, s: layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields }) };
}

test("difficulty as the colour resorts mark it, by region", () => {
  assert.equal(colourOf("easy", true), "blue");
  assert.equal(colourOf("intermediate", true), "red");
  assert.equal(colourOf("easy", false), "green");
  assert.equal(colourOf("expert", false), "double black");
  assert.equal(colourOf(undefined, true), "not given");
});

test("runs by colour and lifts by kind, inside each area", async () => {
  const big = feature(square(X, Y, 0.05), { name: "Big Resort", landuse: "winter_sports" });
  const small = feature(square(X + 0.1, Y, 0.02), { name: "Small Hill", landuse: "winter_sports" });
  const others = [
    // A blue run in two pieces (one name), 1.1 km each.
    line([[X + 0.01, Y + 0.01], [X + 0.01, Y + 0.02]], { "piste:type": "downhill", "piste:difficulty": "easy", name: "Les Combes" }),
    line([[X + 0.01, Y + 0.02], [X + 0.01, Y + 0.03]], { "piste:type": "downhill", "piste:difficulty": "easy", name: "Les Combes" }),
    // The route over them: not counted again.
    feature({ type: "MultiLineString", coordinates: [[[X + 0.01, Y + 0.01], [X + 0.01, Y + 0.03]]] }, { "piste:type": "downhill", name: "Les Combes", type: "route" }, "relation"),
    line([[X + 0.02, Y + 0.01], [X + 0.02, Y + 0.02]], { "piste:type": "downhill", "piste:difficulty": "intermediate", name: "La Rouge" }),
    // Half in, half out: half counted.
    line([0.04, 0.045, 0.05, 0.055, 0.06].map((y) => [X + 0.03, Y + y]), { "piste:type": "downhill", "piste:difficulty": "advanced" }),
    line([[X + 0.01, Y + 0.005], [X + 0.04, Y + 0.045]], { aerialway: "chair_lift", name: "Chair" }),
    line([[X + 0.02, Y + 0.005], [X + 0.02, Y + 0.015]], { aerialway: "platter" }),
    line([[X + 0.02, Y + 0.005], [X + 0.02, Y + 0.015]], { aerialway: "zip_line" }), // not a ski lift
    line([[X + 0.11, Y + 0.005], [X + 0.11, Y + 0.015]], { aerialway: "drag_lift" }),
  ];
  const { fields, s } = await panel([big, small], others);
  const p = big.properties;
  assert.equal(p["_skiarea.summary"], "4.4 km of runs · 2 lifts");
  assert.equal(p["_skiarea.runs"], "1 blue (2.2 km) · 1 red (1.1 km) · black (1.1 km)", "named runs counted once; all measured; the unnamed black, half of it");
  assert.equal(p["_skiarea.lifts"], "1 chair lift · 1 platter");
  assert.equal(small.properties["_skiarea.summary"], "1 lift");
  assert.equal(s.items.find((i) => i.name === "Big Resort").facts[0], "4.4 km of runs · 2 lifts");
  const rows = summarize(p, { fields }).rows;
  assert.ok(rows.some((r) => r[0] === "runs" && r[1].startsWith("1 blue")), "in the popup");
  assert.deepEqual(sortItems(s.items, "field:skiarea.km", { fields }).map((i) => i.name), ["Big Resort", "Small Hill"]);
  assert.deepEqual(sortItems(s.items, "field:skiarea.count", { fields }).map((i) => i.name), ["Big Resort", "Small Hill"]);
});

test("nothing inside: no facts", async () => {
  const empty = feature(square(X, Y, 0.01), { name: "Tube Park", landuse: "winter_sports" });
  await panel([empty], []);
  assert.equal(empty.properties["_skiarea.summary"], undefined);
});
