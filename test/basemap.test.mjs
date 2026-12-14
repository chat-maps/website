import test from "node:test";
import assert from "node:assert/strict";
import { basemapStyle, BASEMAP_TILEJSON, BASEMAP_GLYPHS, BASEMAP_CREDIT } from "../js/core/basemap.js";

test("basemap: Protomaps' tiles from the hosted API, with our key", () => {
  const s = basemapStyle();
  assert.equal(s.version, 8);
  assert.equal(s.sources.protomaps.url, BASEMAP_TILEJSON);
  assert.match(BASEMAP_TILEJSON, /^https:\/\/api\.protomaps\.com\/tiles\/v4\.json\?key=[0-9a-f]+$/);
  assert.match(s.sources.protomaps.attribution, /Protomaps/);
  assert.match(s.sources.protomaps.attribution, /OpenStreetMap/);
  assert.match(BASEMAP_CREDIT, /Protomaps.*OpenStreetMap/);
});

test("basemap: the white flavour, every layer from Protomaps' source", () => {
  const s = basemapStyle();
  assert.match(s.sprite, /\/sprites\/v4\/white$/);
  assert.ok(s.layers.length > 30);
  for (const l of s.layers) if (l.type !== "background") assert.equal(l.source, "protomaps", l.id);
  // Our layers go under its first label, and shading under its first line or label (js/main.js).
  assert.ok(s.layers.some((l) => l.type === "symbol"));
  assert.ok(s.layers.some((l) => l.type === "line"));
});

test("basemap: its glyphs serve the font our own labels use", () => {
  const s = basemapStyle();
  assert.equal(s.glyphs, BASEMAP_GLYPHS);
  const fonts = new Set(s.layers.flatMap((l) => (Array.isArray(l.layout?.["text-font"]) ? l.layout["text-font"] : [])));
  assert.ok(fonts.has("Noto Sans Regular"), [...fonts].join(", "));
});
