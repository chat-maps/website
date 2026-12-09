// Ski runs by difficulty (piste:difficulty), in the colours resorts mark
// them with, which differ by region (js/plugins/pistes/runs.js). A run mapped twice, as
// its pieces and as a route over them, has the route hidden where the
// pieces draw it.

import { DIFFICULTIES, LABELS, palette, inEurope, NO_DIFFICULTY_COLOR, PISTE_COLORS, markCoveredRoutes } from "./runs.js";

const centre = (b) => (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null);

export default {
  id: "pistes",
  name: "Ski run difficulty",
  appliesTo: (layer) => layer.tags?.["piste:type"] !== undefined,
  fields: {
    difficulty: {
      label: "difficulty",
      why: "piste:difficulty",
      popup: false, // (the popup has OSM's own row for it)
      classes: ({ bbox } = {}) => {
        const c = palette(bbox && inEurope(centre(bbox)));
        return [...DIFFICULTIES.map((d) => ({ value: d, label: LABELS[d], color: c[d] })), { value: "none", label: "Not given", color: NO_DIFFICULTY_COLOR }];
      },
      missing: "none",
      colorBy: "difficulty colours",
      colorByWhy: "draw each run in its difficulty's colour, as resorts mark them (blue/red/black in Europe, green/blue/black elsewhere)",
      colors: PISTE_COLORS,
      counts: "majority",
      ownColourWins: true,
    },
  },
  defaultStyle: { colorBy: "pistes.difficulty" },
  enrich(features, { set }) {
    for (const f of features) {
      const d = f.properties["piste:difficulty"];
      set(f, "difficulty", DIFFICULTIES.includes(d) ? d : "none");
    }
    markCoveredRoutes(features);
  },
};
