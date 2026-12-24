// Tag rules as data, so a test can be sent to the worker that reads the map
// data (js/map/core/filters.js "rules") and built there: a feature matches if any rule
// matches it, and a rule matches if each of its keys does:
//   "value"            the tag is that value
//   ["a", "b"]         the tag is one of them
//   "*"                the tag is there
//   { not: ["a", …] }  the tag isn't one of them (or isn't there)
//   "~a"               its ;-list has it (sport=skiing;snowboard has "~skiing")

const test = (want) => {
  if (want === "*") return (v) => v !== undefined;
  if (Array.isArray(want)) return (v) => want.includes(v);
  if (want && typeof want === "object" && Array.isArray(want.not)) return (v) => !want.not.includes(v);
  if (typeof want === "string" && want.startsWith("~")) return (v) => v !== undefined && String(v).split(";").map((s) => s.trim()).includes(want.slice(1));
  return (v) => v === want;
};

/** A test of tags from rules: (tags) => boolean. */
export function matchRules(rules) {
  const compiled = rules.map((r) => Object.entries(r).map(([k, w]) => [k, test(w)]));
  // (Index loops: it's asked of every record a query reads, #842.)
  const every = (r, tags) => { for (let j = 0; j < r.length; j++) if (!r[j][1](tags[r[j][0]])) return false; return true; };
  const match = (tags) => { for (let i = 0; i < compiled.length; i++) if (every(compiled[i], tags)) return true; return false; };
  match.keys = [...new Set(rules.flatMap((r) => Object.keys(r)))]; // (the keys it reads: js/goblin/columns.js)
  // (Its rules, one by one: what it matches, one of them does. js/goblin/kinds.js kindsFor.)
  if (rules.length > 1) match.anyOf = compiled.map((r, i) => Object.assign((tags) => every(r, tags), { keys: Object.keys(rules[i]) }));
  return match;
}
