// Base lifts and mid-mountain ones (js/plugins/lifts/ends.js): whether a car park, bus
// stop or station is by a lift's bottom station. At first the bottom is
// taken to be the line's first point (OpenStreetMap draws lifts uphill);
// once the layer is drawn, heights say which end is lower.

import { ARRIVAL_RULES, ARRIVAL_RADIUS, arrivalsAtEnds, isBase, liftEnds } from "./ends.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
const WHY = "a car park, bus stop or station by its bottom station";

export default {
  id: "lifts",
  name: "Base lifts",
  appliesTo: (layer) => layer.tags?.aerialway !== undefined,
  fields: {
    base: {
      label: "starts",
      why: `whether OpenStreetMap has a car park, bus stop or station within ${ARRIVAL_RADIUS} m of its bottom station`,
      popup: "end",
      classes: [
        { value: true, label: "base", text: `at the base: ${WHY.replace("its bottom station", "it")}`, badge: true, badgeWhy: `a base lift: ${WHY}` },
        { value: false, label: "mid-mountain", text: "mid-mountain: reached on skis or by other lifts" },
      ],
      sort: "base lifts first",
      breakdown: true,
      breakdownWhy: "base lifts have a car park, bus stop or station by their bottom station; the rest you reach on skis or by other lifts",
    },
    // Which ends have a way of arriving by them: [first point, last point].
    ends: { popup: false },
  },
  async enrich(features, { bbox, osm, heightAt, set }) {
    const lifts = features.filter((f) => /LineString/.test(f.geometry?.type || ""));
    if (!lifts.length) return;
    // Looked for a little past the box, for lifts at its edge.
    const pad = ARRIVAL_RADIUS / 100000;
    const near = await osm([bbox[0] - pad * 1.5, bbox[1] - pad, bbox[2] + pad * 1.5, bbox[3] + pad], ARRIVAL_RULES);
    for (const f of lifts) {
      const at = arrivalsAtEnds(f, near);
      if (!at) continue;
      set(f, "ends", at);
      set(f, "base", isBase(at));
    }
    const stats = { arrivals: near.length };
    if (!heightAt) return { stats };
    const later = Promise.all(lifts.filter((f) => f.properties["_lifts.ends"]).map(async (f) => {
      const [a, b] = liftEnds(f.geometry);
      const [ha, hb] = await Promise.all([heightAt(a, 14), heightAt(b, 14)]);
      return [ref(f), { base: isBase(f.properties["_lifts.ends"], ha, hb) }];
    })).then((pairs) => new Map(pairs));
    return { stats, later };
  },
};
