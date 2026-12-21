// The SQL page's strip of examples (sql.js, sql.html #strip): a picture of each one's
// result (examples.js thumbOf's) and a short name, at the top of the side, for good. The first is the query a
// visit with none of its own runs. Shrunk (its ×, or once the visitor types a query or opens
// the help), a row of small pictures, as the page remembers (localStorage, SHRUNK).
export const STRIP = [
  { label: "Kitchener's neighbourhoods, coloured by their playgrounds", name: "Playgrounds by area" },
  { label: "Kitchener in a grid: which spots have a supermarket, a pharmacy and a school within 800 m", name: "15-minute neighbourhoods" },
  { label: "Kitchener's bus routes, in their own colours", name: "Bus routes, in colour" },
  { label: "Waterloo's parks, their nearest bus stops, and the routes that stop there", name: "Parks → stops → routes" },
  { label: "how far Waterloo homes are from a bus stop, as a chart", name: "Walk to a stop (chart)" },
  { label: "ski runs in The Blue Mountains, on the map", name: "Ski runs" },
];
export const SHRUNK = "sql-strip-shrunk";

/** Which of the strip's examples a query is (its SQL, as the example has it, give or take
 *  space at its ends): its place in STRIP, or -1. `examples`: examples.js's. */
export function stripIndex(sql, examples) {
  const s = String(sql).trim();
  return STRIP.findIndex((x) => examples.find((e) => e.label === x.label)?.sql.trim() === s);
}
