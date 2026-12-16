// Which shapes a goblin tile keeps apart, as huge shapes (tools/goblin/themed.mjs, kinds.mjs).
// A shape bigger than this (as JSON) is read apart: about 1,500 points.
export const BIG = 20000;
// Without writing the JSON: a coordinate takes 6 ("[0,0],") to 23 ("[-180.12345,-85.12345],")
// characters, and a shape's brackets and names a few more per line, so only shapes in between
// need it written to tell.
const points = (g) => {
  switch (g.type) {
    case "Point": return [1, 1];
    case "LineString": case "MultiPoint": return [g.coordinates.length, 1];
    case "Polygon": case "MultiLineString": return [g.coordinates.reduce((n, l) => n + l.length, 0), g.coordinates.length];
    case "MultiPolygon": { let n = 0, l = 0; for (const p of g.coordinates) for (const r of p) { n += r.length; l++; } return [n, l]; }
    case "GeometryCollection": { let n = 0, l = 0; for (const x of g.geometries) { const [a, b] = points(x); n += a; l += b + 1; } return [n, l]; }
  }
  return [Infinity, 0];
};
export const isBig = (g) => {
  const [n, lines] = points(g);
  if (n * 23 + lines * 4 + 80 <= BIG) return false;
  if (n * 6 > BIG) return true;
  return JSON.stringify(g).length > BIG;
};
