// For tests: a plugin that is a layer's source (js/map/plugins/: features), with
// three made-up areas in Victoria. Importing this adds it to PLUGINS.
import { PLUGINS } from "../js/map/plugins/index.js";

const square = (x, y, d = 0.01) => ({ type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
export const AREAS = [
  { id: "A1", people: 500, renters: 300, at: [-123.37, 48.42] },
  { id: "A2", people: 800, renters: 200, at: [-123.35, 48.43] },
  { id: "A3", people: 300, renters: null, at: [-123.2, 48.6] }, // outside the box below
];
export const VICTORIA = [-123.4, 48.4, -123.3, 48.47];

export const testSource = {
  id: "testsource",
  name: "Test areas",
  appliesTo: () => false, // never to an OSM layer
  calls: [],
  async features(ctx) {
    testSource.calls.push({ bbox: ctx.bbox, source: ctx.layer.source });
    const [w, s, e, n] = ctx.bbox;
    return AREAS.filter(({ at: [x, y] }) => x >= w && x <= e && y >= s && y <= n).map((a) => ({
      type: "Feature",
      properties: { "@type": "testsource", "@id": a.id, level: ctx.layer.source.level, people: a.people, renters: a.renters },
      geometry: square(...a.at),
    }));
  },
  fields: {
    renters: { label: "Renters", popup: "top", value: (p) => p.renters },
    share: { type: "number", label: "% renters", popup: "top", unit: "%", colorBy: "shade by % renters",
      value: (p) => (Number.isFinite(p.renters) && p.people ? Math.round((100 * p.renters) / p.people) : null) },
  },
  enrich: async (features, { set }) => {
    for (const f of features) set(f, "seen", true);
  },
  credit: () => [{ group: "Data", name: "Test areas" }],
};

if (!PLUGINS.includes(testSource)) PLUGINS.push(testSource);
