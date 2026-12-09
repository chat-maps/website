// Ski runs by difficulty (piste:difficulty), in the colours resorts mark
// them with, which differ by region (js/plugins/pistes/runs.js). A run mapped twice, as
// its pieces and as a route over them, has the route hidden where the
// pieces draw it.

import { DIFFICULTIES, LABELS, palette, inEurope, NO_DIFFICULTY_COLOR, PISTE_COLORS, markCoveredRoutes } from "./runs.js";
import { SKI_AREAS } from "../skiareas.js";
import { esc, humanize } from "../../core/featureinfo.js";

const centre = (b) => (b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null);

export default {
  id: "pistes",
  name: "Ski run difficulty",
  appliesTo: (layer) => layer.tags?.["piste:type"] !== undefined,
  slope: "down",
  places: SKI_AREAS,
  // Runs may only have a piste name; one down a road goes by the run's name.
  nameOf: (p) => p.name ?? p["piste:name"],
  // Two runs may share a name: pieces join only with the same difficulty.
  joinBy: (p) => p["piste:difficulty"],
  fields: {
    difficulty: {
      label: "difficulty",
      why: "piste:difficulty",
      popup: "top", // (OSM's own value, whatever it is)
      format: (v, p) => p["piste:difficulty"] && esc(humanize(p["piste:difficulty"])),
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
    grooming: { label: "grooming", why: "piste:grooming", popup: "top", value: (p) => p["piste:grooming"],
      format: (g) => esc({ classic: "groomed", mogul: "moguls", backcountry: "not groomed" }[g] || humanize(g)) },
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
