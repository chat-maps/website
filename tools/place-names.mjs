// Short names for places whose OSM name starts with an administrative word:
// "Municipality of Jasper" is what people call Jasper. Used by
// tools/build-places.mjs to also index such places under the short name, so
// search (which reads the shard of the query's first two letters) finds them.

import { normalize } from "../js/core/places.js";

// Longest first, so "Rural Municipality of" wins over "Municipality of".
const PREFIXES = [
  "Corporation of the", "District Council of", "Council of",
  "Regional Municipality of", "Rural Municipality of", "Municipal District of", "Municipality of",
  "Regional District of", "District of", "Summer Village of", "Village of",
  "Rural Community of", "Community of", "Rural City of", "City of", "Town of", "Township of",
  "Shire of", "Borough of", "County of", "Region of", "Province of", "Prefecture of", "Hamlet of",
].sort((a, b) => b.length - a.length);

const PREFIX = new RegExp(`^(?:the )?(?:${PREFIXES.join("|")}) (.+)$`, "i");

/** "Municipality of Jasper" → "Jasper"; null when the name has no such prefix. */
export function shortName(name) {
  return PREFIX.exec(name.trim())?.[1].trim() || null;
}

/**
 * Extra index lines for places listed under a long administrative name, each
 * the same place under its short name. Skipped when another place in the same
 * region already has that name (Region of Waterloo stays out of "Waterloo",
 * Ontario, where the city is).
 * @param {string[]} lines  index lines, see js/core/places.js
 * @returns {string[]}
 */
export function shortNameLines(lines) {
  const rows = lines.map((l) => l.split("\t"));
  const taken = new Set(rows.map(([, name, , context]) => `${normalize(name)}|${context}`));
  const out = [];
  for (const row of rows) {
    const short = shortName(row[1]);
    if (!short) continue;
    const k = `${normalize(short)}|${row[3]}`;
    if (taken.has(k)) continue;
    taken.add(k);
    out.push([row[0], short, ...row.slice(2)].join("\t"));
  }
  return out;
}
