// Open now, from opening_hours (js/core/hours.js): each place's state at
// this minute, for the layer's panel ("41 open now · 12 closed now · 3
// hours not understood · 54 no hours given", each to pick out) and its
// rows and popups ("open until 22:00", "closed · opens tomorrow 11:00").
// Checked again each minute (refresh). Issue #6.

import { parseHours, openAt, describeOpen, localTime } from "../../core/hours.js";

const ref = (f) => `${f.properties["@type"]}/${f.properties["@id"]}`;

// Layers of places that keep hours: shops, restaurants, libraries, museums, gyms…
const KEYS = ["shop", "amenity", "tourism", "leisure", "healthcare", "craft", "office", "club"];
const appliesTo = (layer) => !layer.source && KEYS.some((k) => layer.tags?.[k] !== undefined);

// The time zone to read a place's hours in: undefined, this computer's.
// (A map of somewhere else reads them by the clock here; see the pull request.)
export const timeZoneAt = () => undefined;

const parsed = new Map(); // an opening_hours value -> its rules, or null
const rulesOf = (v) => { if (!parsed.has(v)) parsed.set(v, parseHours(v)); return parsed.get(v); };

/** A place's state now: { now: "open" | "closed" | "unknown", text } or null (no hours given). */
export function stateOf(props, date = new Date(), timeZone) {
  const v = props.opening_hours;
  if (typeof v !== "string" || !v.trim()) return null;
  const rules = rulesOf(v);
  if (!rules) return { now: "unknown", text: undefined };
  const t = localTime(date, timeZone);
  const s = openAt(rules, t);
  return { now: s.open ? "open" : "closed", text: describeOpen(s, t.day) };
}

const WHY = "from opening_hours, by this computer's clock";
function facts(features, date) {
  const out = [];
  for (const f of features) {
    const s = stateOf(f.properties, date, timeZoneAt(f));
    out.push([f, { now: s?.now, next: s?.text }]);
  }
  return out;
}

export default {
  id: "open",
  name: "Open now",
  appliesTo,
  fields: {
    now: {
      label: "open now", why: WHY, popup: false,
      classes: [
        { value: "open", label: "open now", color: "#16a34a" },
        { value: "closed", label: "closed now", color: "#9ca3af" },
        { value: "unknown", label: "hours not understood", color: "#d97706", text: "hours not understood: OpenStreetMap has them, in a form this map can't read" },
        { value: "none", label: "no hours given", color: "#e5e7eb" },
      ],
      missing: "none",
      breakdown: true,
      breakdownWhy: `${WHY}; checked each minute. "Hours not understood": dates, sunrise, "by appointment" and the like`,
      colorBy: "colour by open now",
      colorByWhy: "open now green, closed grey, from opening_hours",
    },
    // In words: the row's first fact and the popup's.
    next: { label: "now", why: WHY, popup: "top", fact: true, replacesFact: "hours" },
  },
  enrich(features, { set }) {
    for (const [f, v] of facts(features, new Date())) { set(f, "now", v.now); set(f, "next", v.next); }
  },
  // Each minute: the places whose state changed, as later facts (js/plugins/index.js refreshLayer).
  refresh(features, date = new Date()) {
    const changes = new Map();
    for (const [f, v] of facts(features, date)) if (f.properties["_open.now"] !== v.now || f.properties["_open.next"] !== v.next) changes.set(ref(f), v);
    return changes;
  },
};
