// The SQL page's result cells (sql.js): what a value links to.
const OSM = { n: "node", w: "way", r: "relation" };
// An OSM id's page on openstreetmap.org, for a column named osm or ending in _osm
// (way_osm, other_osm: two ids in a row): its value an id, n, w or r and a number. Else null.
export function osmUrl(column, v) {
  const m = /(?:^|_)osm$/i.test(String(column)) && typeof v === "string" && /^([nwr])(\d+)$/.exec(v);
  return m ? `https://www.openstreetmap.org/${OSM[m[1]]}/${m[2]}` : null;
}
