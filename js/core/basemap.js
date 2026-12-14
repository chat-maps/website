// SPDX-License-Identifier: AGPL-3.0-only
// The basemap: Protomaps' vector tiles, from their hosted API, drawn in their
// "white" flavour, a pale style made to sit under thematic layers. The style
// is made here from the flavour (@protomaps/basemaps), so a flavour of our own
// is a table of colours away.
//
// The key isn't a secret: it's in every page, and the API only answers pages
// on the domains it's set up for (www.furfle.com and the Workers previews).
import { layers, namedFlavor } from "../lib/protomaps-basemaps.js";

export const PROTOMAPS_KEY = "bdf38814d0554938";
export const BASEMAP_TILEJSON = `https://api.protomaps.com/tiles/v4.json?key=${PROTOMAPS_KEY}`;
const ASSETS = "https://protomaps.github.io/basemaps-assets";
export const BASEMAP_GLYPHS = `${ASSETS}/fonts/{fontstack}/{range}.pbf`;
export const BASEMAP_CREDIT = "© Protomaps © OpenStreetMap contributors";
const ATTRIBUTION = '<a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

/** The basemap's MapLibre style, in a named Protomaps flavour. */
export function basemapStyle(flavor = "white") {
  return {
    version: 8,
    glyphs: BASEMAP_GLYPHS,
    sprite: `${ASSETS}/sprites/v4/${flavor}`,
    sources: { protomaps: { type: "vector", url: BASEMAP_TILEJSON, attribution: ATTRIBUTION } },
    layers: layers("protomaps", namedFlavor(flavor), { lang: "en" }),
  };
}
