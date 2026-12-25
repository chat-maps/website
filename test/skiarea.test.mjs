// Ski areas' runs and lifts, gathered onto them (js/map/plugins/skiarea).

import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichLayer, fitFields } from "../js/map/plugins/index.js";
import { layerSummary, sortItems } from "../js/map/core/layerbar.js";
import { summarize } from "../js/map/core/featureinfo.js";
import { matchRules } from "../js/shared/rules.js";
import { colourOf, mixBar } from "../js/map/plugins/skiarea/index.js";

let id = 0;
const square = (x, y, d) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const feature = (geometry, tags, type = "way") => ({ type: "Feature", geometry, properties: { "@type": type, "@id": ++id, ...tags } });
const line = (pts, tags, type) => feature({ type: "LineString", coordinates: pts }, tags, type);
const osmOf = (all) => async (_, rules) => { const t = matchRules(rules); return all.filter((f) => t(f.properties)); };

// Châtel-ish (Europe: blue is easy, red intermediate); 0.01° of latitude ≈ 1.1 km.
const X = 6.8, Y = 46.25;
async function panel(areas, others, heightAt) {
  const r = await enrichLayer(areas, { tags: { landuse: "winter_sports" } }, { bbox: [X - 0.1, Y - 0.1, X + 0.2, Y + 0.2], osm: osmOf(others), heightAt });
  const fields = fitFields(r.fields, r.features);
  return { fields, later: r.later, s: layerSummary({ type: "FeatureCollection", features: r.features }, {}, { fields }) };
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
  big.properties._area = 2.1e7; // as measured once drawn (js/shared/measure.js)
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
  assert.equal(p["_skiarea.summary"], "2 runs · 4.4 km · 2 lifts");
  assert.equal(p["_skiarea.runs"], "1 blue (2.2 km) · 1 red (1.1 km) · black (1.1 km)", "named runs counted once; all measured; the unnamed black, half of it");
  assert.equal(p["_skiarea.lifts"], "1 chair lift · 1 platter");
  assert.equal(small.properties["_skiarea.summary"], "1 lift");
  // Its size after its runs and lifts, not in the size column: the room for them.
  const bigItem = s.items.find((i) => i.name === "Big Resort");
  assert.equal(bigItem.facts[0], "2 runs · 4.4 km · 2 lifts · 21 km²");
  assert.equal(bigItem.noSize, true);
  const rows = summarize(p, { fields }).rows;
  assert.ok(rows.some((r) => r[0] === "runs" && r[1].includes("1 blue (2.2 km)")), "in the popup");
  assert.deepEqual(sortItems(s.items, "field:skiarea.km", { fields }).map((i) => i.name), ["Big Resort", "Small Hill"]);
  assert.deepEqual(sortItems(s.items, "field:skiarea.count", { fields }).map((i) => i.name), ["Big Resort", "Small Hill"]);
  // Its runs' colours, easiest first, as long as their runs: a bar under its name.
  const bar = s.items.find((i) => i.name === "Big Resort").bar;
  assert.deepEqual(bar.map((b) => [b.label, b.color]), [["blue", "#2563eb"], ["red", "#dc2626"], ["black", "#111111"]]);
  assert.ok(Math.abs(bar[0].n - 2 * bar[1].n) < 1);
  assert.equal(s.items.find((i) => i.name === "Small Hill").bar, null, "no runs: no bar");
  assert.match(rows.find((r) => r[0] === "runs")[1], /^<span class="mix"><span style="flex:/, "and in the popup");
  assert.equal(p["_skiarea.nruns"], 2);
});

test("the bar, from a mix as drawn: nothing to draw, nothing", () => {
  assert.equal(mixBar([]), "");
  assert.match(mixBar([{ label: "blue", color: "#00f", n: 3 }, { label: "red", color: "#f00", n: 1 }]), /title="blue: 75%/);
});

test("vertical drop, once heights come: highest station or run end to lowest", async () => {
  const area = feature(square(X, Y, 0.05), { name: "Steep", landuse: "winter_sports" });
  const others = [
    line([[X + 0.01, Y + 0.01], [X + 0.01, Y + 0.04]], { aerialway: "gondola" }),
    line([[X + 0.01, Y + 0.04], [X + 0.02, Y + 0.002]], { "piste:type": "downhill", "piste:difficulty": "advanced", name: "Down" }),
    line([[X + 0.02, Y + 0.06], [X + 0.02, Y + 0.07]], { aerialway: "chair_lift" }), // outside: its stations don't count
  ];
  // Height rises northwards: 1,000 m at Y, 100 m per 0.01°.
  const heightAt = async ([, lat]) => 1000 + (lat - Y) * 10000;
  const { later } = await panel([area], others, heightAt);
  assert.equal(area.properties["_skiarea.summary"], "1 run · 4.3 km · 1 lift", "before the heights");
  const facts = new Map((await Promise.all(later)).flat()).get(`way/${area.properties["@id"]}`);
  assert.equal(Math.round(facts["_skiarea.vertical"]), 380);
  assert.equal(facts["_skiarea.drop"], "380 m, from 1,020 m to 1,400 m");
  assert.equal(facts["_skiarea.summary"], "1 run · 4.3 km · 1 lift · 380 m vertical");
});

test("nothing inside: no facts", async () => {
  const empty = feature(square(X, Y, 0.01), { name: "Tube Park", landuse: "winter_sports" });
  await panel([empty], []);
  assert.equal(empty.properties["_skiarea.summary"], undefined);
});
