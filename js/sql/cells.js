// The SQL page's result cells (sql.js): what a value links to.
const OSM = { n: "node", w: "way", r: "relation" };
// An OSM id's page on openstreetmap.org, for a value shaped like one, n, w or r and a
// number (w45), in any column (junctions' node and way, a join's other_osm). Else null.
export function osmUrl(v) {
  const m = typeof v === "string" && /^([nwr])(\d+)$/.exec(v);
  return m ? `https://www.openstreetmap.org/${OSM[m[1]]}/${m[2]}` : null;
}
