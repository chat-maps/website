import test from "node:test";
import assert from "node:assert/strict";
import { positronOnProtomaps } from "../js/core/positron-protomaps.js";

const POSITRON = {
  version: 8,
  sprite: "https://tiles.openfreemap.org/sprites/ofm_f384/ofm",
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: { openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "rgb(242,243,240)" } },
    { id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 12, paint: { "fill-color": "rgb(234, 234, 229)" } },
    { id: "label_city", type: "symbol", source: "openmaptiles", "source-layer": "place", layout: { "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]], "text-font": ["Noto Sans Regular"] }, paint: { "text-color": "#000" } },
    { id: "highway-shield-non-us", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", layout: { "icon-image": ["concat", "road_", ["get", "ref_length"]], "text-field": ["to-string", ["get", "ref"]] } },
    { id: "something_new", type: "line", source: "openmaptiles", "source-layer": "transportation" },
  ],
};

test("positron-protomaps: Positron's layers, from Protomaps' tiles", () => {
  const s = positronOnProtomaps(POSITRON, "pmtiles://https://example.test/a.pmtiles", "Protomaps");
  assert.deepEqual(s.sources, { protomaps: { type: "vector", url: "pmtiles://https://example.test/a.pmtiles", attribution: "Protomaps" } });
  assert.equal(s.sprite, POSITRON.sprite);
  assert.equal(s.glyphs, POSITRON.glyphs);
  assert.deepEqual(s.layers.map((l) => l.id), ["background", "building", "label_city", "highway-shield-non-us"]);
  const [bg, building, city, shield] = s.layers;
  assert.equal(bg, POSITRON.layers[0]);
  assert.equal(building["source-layer"], "buildings");
  assert.equal(building.minzoom, 13);
  assert.deepEqual(building.paint, POSITRON.layers[1].paint);
  assert.equal(city["source-layer"], "places");
  assert.deepEqual(city.layout["text-field"], ["coalesce", ["get", "name:en"], ["get", "name"]]);
  assert.deepEqual(city.layout["text-font"], ["Noto Sans Regular"]);
  assert.ok(city.layout["symbol-sort-key"]);
  assert.equal(shield["source-layer"], "roads");
  assert.deepEqual(shield.layout["text-field"], ["to-string", ["get", "shield_text"]]);
  for (const l of s.layers.slice(1)) assert.equal(l.source, "protomaps");
});
