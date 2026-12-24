// Census figures as dots (js/map/core/dots.js): sets of counts that divide a
// total (renters and owners, ways to get to work, age bands…), one dot per so
// many, a colour per group, placed in each dissemination area's populated
// blocks. A dots layer: source { plugin: "census", level: "dots", set: "tenure", year: 2021 }.

import { perAt } from "../../core/dots.js";

// A group's count from an area's figures: the fields added up (`add`), or
// what's left of a total (`rest`, less `minus`: born in Canada is the
// population less immigrants and non-permanent residents).
// unit: what one counts; weight: the blocks' figure to share an area's dots by.
export const DOT_SETS = {
  tenure: {
    label: "renters and owners", unit: ["household", "households"], weight: "households",
    words: ["renters and owners", "owners and renters", "renters vs owners", "owners vs renters", "renters versus owners", "rent or own", "renting or owning", "tenure", "renters", "owners", "homeowners", "renter", "owner"],
    groups: [{ key: "owner", label: "owners", add: ["hh_owner"] }, { key: "renter", label: "renters", add: ["hh_renter"] }],
  },
  commute: {
    label: "how people get to work", unit: ["commuter", "commuters"], weight: "pop", note: "other ways (taxi, motorcycle…) aren't shown",
    words: ["how people get to work", "how people commute", "getting to work", "ways to work", "commute", "commuting", "commutes", "commuters", "mode of transport", "modes of transport", "mode share", "transportation mode"],
    groups: [
      { key: "car", label: "car, truck or van", add: ["commute_car"] }, { key: "transit", label: "public transit", add: ["commute_transit"] },
      { key: "walk", label: "walk", add: ["commute_walk"] }, { key: "bike", label: "bike", add: ["commute_bike"] },
    ],
  },
  age: {
    label: "age groups", unit: ["person", "people"], weight: "pop",
    words: ["age groups", "age group", "age bands", "ages", "age", "young and old", "kids and seniors", "children and seniors"],
    groups: [
      { key: "0_14", label: "0–14", add: ["age_0_14"] }, { key: "15_34", label: "15–34", add: ["age_15_19", "age_20_34"] },
      { key: "35_64", label: "35–64", add: ["age_35_49", "age_50_64"] }, { key: "65plus", label: "65 and over", add: ["age_65plus"] },
    ],
  },
  dwelling: {
    label: "housing types", unit: ["home", "homes"], weight: "households",
    words: ["housing types", "housing type", "dwelling types", "dwelling type", "types of housing", "types of homes", "kinds of housing", "built form", "houses and apartments", "apartments and houses"],
    groups: [
      { key: "detached", label: "single-detached houses", add: ["dwell_detached"] }, { key: "attached", label: "semi-detached and row houses", add: ["dwell_semi", "dwell_row"] },
      { key: "low", label: "duplexes and low-rise apartments", add: ["dwell_duplex", "dwell_apt_low"] }, { key: "high", label: "apartments, 5+ storeys", add: ["dwell_apt5plus"] },
    ],
  },
  household: {
    label: "household types", unit: ["household", "households"], weight: "households",
    words: ["household types", "household type", "types of households", "kinds of households", "family types", "families", "households"],
    groups: [
      { key: "alone", label: "living alone", add: ["hh_1person"] }, { key: "couple_kids", label: "couples with children", add: ["hh_couple_kids"] },
      { key: "one_parent", label: "one-parent families", add: ["hh_one_parent"] }, { key: "other", label: "other households", rest: "households", minus: ["hh_1person", "hh_couple_kids", "hh_one_parent"] },
    ],
  },
  origins: {
    label: "immigrants", unit: ["person", "people"], weight: "pop",
    words: ["immigrants and canadian-born", "immigrants", "immigrant", "immigration", "newcomers", "origins", "born in canada", "where people were born", "canadian-born"],
    groups: [
      { key: "born_here", label: "born in Canada", rest: "pop_sample", minus: ["immigrants", "non_permanent"] }, { key: "earlier", label: "immigrated before 2016", rest: "immigrants", minus: ["immigrants_recent"] },
      { key: "recent", label: "immigrated 2016–2021", add: ["immigrants_recent"] }, { key: "non_permanent", label: "non-permanent residents", add: ["non_permanent"] },
    ],
  },
  language: {
    label: "mother tongue", unit: ["person", "people"], weight: "pop", note: "English is everyone else: those with English and another mother tongue too",
    words: ["mother tongue", "mother tongues", "first language", "languages", "language", "english and french"],
    groups: [
      { key: "english", label: "English", rest: "pop_lang", minus: ["mother_french", "mother_other"] }, { key: "french", label: "French", add: ["mother_french"] },
      { key: "other", label: "neither English nor French", add: ["mother_other"] },
    ],
  },
  built: {
    label: "when homes were built", unit: ["home", "homes"], weight: "households",
    words: ["when homes were built", "when housing was built", "age of buildings", "age of housing", "age of homes", "building age", "housing age", "year built", "when built"],
    groups: [{ key: "pre1961", label: "1960 or before", add: ["built_pre1961"] }, { key: "1961_2000", label: "1961–2000", add: ["built_1961_2000"] }, { key: "2001plus", label: "2001–2021", add: ["built_2001plus"] }],
  },
};

// Colours for groups: told apart easily, on a light map and from each other.
export const DOT_COLORS = ["#2563eb", "#f97316", "#16a34a", "#db2777", "#7c3aed"];

/**
 * An area's count for each group of a set, or null when any is withheld
 * (Statistics Canada suppresses small areas' figures): left out, not guessed.
 */
export function setCounts(set, p) {
  const out = {};
  for (const g of set.groups) {
    const fields = g.rest ? [g.rest, ...g.minus] : g.add;
    if (!fields.every((k) => Number.isFinite(p[k]))) return null;
    out[g.key] = Math.max(0, g.rest ? p[g.rest] - g.minus.reduce((a, k) => a + p[k], 0) : g.add.reduce((a, k) => a + p[k], 0));
  }
  return out;
}

// Asks for dots: "as dots", "dot density", "a dot map".
const DOTS = /\bdots?\b|\bdot[- ]?density\b|\bdot\s+maps?\b/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The set a message asks for as dots ("renters and owners as dots"): its key, or null. */
export function dotSetIn(text) {
  const t = String(text).toLowerCase().replace(/[’']/g, "'");
  if (!DOTS.test(t)) return null;
  // The longest words said, so "immigrants and canadian-born" beats "immigrants".
  let best = null;
  for (const [key, set] of Object.entries(DOT_SETS)) {
    for (const w of set.words) if (new RegExp(`(^|[^\\p{L}])${esc(w)}($|[^\\p{L}])`, "iu").test(t) && (!best || w.length > best.w.length)) best = { key, w };
  }
  return best?.key || null;
}

/** "1 dot = 10 households" */
export const perDotText = (set, per) => `1 dot = ${new Intl.NumberFormat("en").format(per)} ${per === 1 ? set.unit[0] : set.unit[1]}`;

/**
 * A dots layer's field: the group, a colour each, its legend saying what a
 * dot counts (from the dots drawn: their `per`).
 */
export function dotFields(setKey) {
  const set = DOT_SETS[setKey];
  if (!set) return {};
  return {
    dot: {
      label: set.label, colorBy: set.label, popup: "top", why: "Statistics Canada, 2021 Census: a dot is placed at random within its dissemination area's populated blocks, so it isn't a home",
      classes: set.groups.map((g, i) => ({ value: g.key, label: g.label, color: DOT_COLORS[i % DOT_COLORS.length] })),
      // (At the zoom the map or picture is at: fewer per dot zoomed in, js/map/core/dots.js.)
      legendNote: (fc, zoom) => {
        const per = perAt(fc, zoom);
        return per ? perDotText(set, per) : null;
      },
    },
  };
}
