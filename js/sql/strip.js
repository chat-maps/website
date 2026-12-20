// The SQL page's strip of examples (sql.js, sql.html #strip): a picture of each one's
// result and a short name, at the top of the side, for good. The first is the query a
// visit with none of its own runs. Shrunk (its ×), a row of small pictures, as the page
// remembers (localStorage, SHRUNK).
export const STRIP = [
  { label: "Kitchener's neighbourhoods, coloured by their playgrounds", img: "/img/sql/choropleth.jpg", name: "Playgrounds by area" },
  { label: "Waterloo's parks, their nearest bus stops, and the routes that stop there", img: "/img/sql/routes.jpg", name: "Parks → stops → routes" },
  { label: "cafés in each of Kitchener's neighbourhoods, as bubbles", img: "/img/sql/bubbles.jpg", name: "Cafés as bubbles" },
  { label: "how far Waterloo homes are from a bus stop, as a chart", img: "/img/sql/chart.jpg", name: "Walk to a stop (chart)" },
  { label: "Blue Mountain's runs, on the map", img: "/img/sql/ski.jpg", name: "Ski runs" },
  { label: "Kitchener's parks and bus stops, in its boundary", img: "/img/sql/boundary.jpg", name: "Parks and stops, in layers" },
];
export const SHRUNK = "sql-strip-shrunk";

/** Which of the strip's examples a query is (its SQL, as the example has it, give or take
 *  space at its ends): its place in STRIP, or -1. `examples`: examples.js's. */
export function stripIndex(sql, examples) {
  const s = String(sql).trim();
  return STRIP.findIndex((x) => examples.find((e) => e.label === x.label)?.sql.trim() === s);
}
