// Base lifts and mid-mountain ones (js/map/plugins/lifts/ends.js): whether a car park, bus
// stop or station is by a lift's bottom station. At first the bottom is
// taken to be the line's first point (OpenStreetMap draws lifts uphill);
// once the layer is drawn, heights say which end is lower.

import { ARRIVAL_RULES, ARRIVAL_RADIUS, arrivalsAtEnds, isBase, liftEnds } from "./ends.js";
import { SKI_AREAS } from "../skiareas.js";
import { boxesAround } from "../../core/near.js";
import { esc } from "../../core/featureinfo.js";
import { countOf, metresOf } from "../numbers/index.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;
const WHY = "a car park, bus stop or station by its bottom station";
// Seats per what, by kind of lift.
const PER = { chair_lift: "per chair", gondola: "per cabin", cable_car: "per cabin", mixed_lift: "per chair or cabin" };
/** A ride's minutes: "6", "5,50" (a decimal comma), "5.5", "5:30" (5½); null for anything else. */
export function minutesOf(v) {
  const s = String(v ?? "").trim();
  let m = /^(\d+(?:[.,]\d+)?)$/.exec(s);
  if (m) return Number(m[1].replace(",", "."));
  m = /^(\d+):([0-5]\d)$/.exec(s);
  return m ? Number(m[1]) + Number(m[2]) / 60 : null;
}

export default {
  id: "lifts",
  name: "Base lifts",
  busy: "finding where lifts arrive",
  appliesTo: (layer) => layer.tags?.aerialway !== undefined,
  slope: "up",
  places: SKI_AREAS,
  fields: {
    // From the lift's own aerialway:* tags, at the top of its popup: numbers, to sort and
    // filter by ("quickest" is the panel's other way round: longest ride first).
    duration: { label: "duration", why: "aerialway:duration", popup: "top", type: "number", value: (p) => minutesOf(p["aerialway:duration"]),
      format: (v) => `${Math.round(v * 10) / 10} min`, sort: "longest ride", units: { min: 1, mins: 1, minute: 1, minutes: 1 } },
    capacity: { label: "capacity", why: "aerialway:capacity", popup: "top", type: "number", value: (p) => countOf(p["aerialway:capacity"]),
      format: (v) => `${v.toLocaleString("en")} people an hour`, sort: "most people an hour", units: { "people an hour": 1, "people per hour": 1, people: 1 } },
    seats: { label: "seats", why: "aerialway:occupancy", popup: "top", type: "number", value: (p) => countOf(p["aerialway:occupancy"]),
      format: (v, p) => (p ? `${v} ${PER[p.aerialway] || "each"}` : `${v} seats`), sort: "most seats", units: { seat: 1, seats: 1, "seater": 1, person: 1 } },
    vertical: { label: "vertical", why: "aerialway:difference: how far it climbs", popup: "top", type: "number", value: (p) => metresOf(p["aerialway:difference"]),
      format: (v) => `${Math.round(v).toLocaleString("en")} m`, sort: "biggest climb", units: { m: 1, metres: 1, meters: 1, ft: 0.3048, feet: 0.3048 } },
    comfort: { label: "comfort", why: "aerialway:bubble, aerialway:heating, aerialway:detachable", popup: "top",
      value: (p) => [p["aerialway:bubble"] === "yes" && "bubble", p["aerialway:heating"] === "yes" && "heated seats", p["aerialway:detachable"] === "yes" && "detachable"].filter(Boolean).join(", "),
      format: esc },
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
  async enrich(features, { osm, heightAt, set }) {
    const lifts = features.filter((f) => /LineString/.test(f.geometry?.type || ""));
    if (!lifts.length) return;
    // Looked for only by the lifts' ends (a little past the box, for lifts at its
    // edge), not in the whole box: a box round Utah's lifts is all of Utah (issue #277).
    const near = await osm(boxesAround(lifts.flatMap((f) => liftEnds(f.geometry) || []), ARRIVAL_RADIUS * 1.1), ARRIVAL_RULES);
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
