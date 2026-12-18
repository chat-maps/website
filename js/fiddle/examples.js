// SPDX-License-Identifier: AGPL-3.0-only
// osmfiddle's examples (#423): each runs as it is, against the planet.

export const EXAMPLES = [
  {
    name: "How far to an emergency department? (Toronto)",
    code: `const city = await osm.area("Toronto");
const hospitals = await osm.features({ area: city, tags: { amenity: "hospital" } });
const er = osm.ops.where(hospitals, { emergency: "yes" });
log(\`\${hospitals.features.length} hospitals, \${er.features.length} with an emergency department\`);

// A grid of ~500 m squares over the city, each shaded by how far it is to the nearest ER.
const [w, s, e, n] = city.bbox, step = 0.005;
const ers = er.features.map(osm.ops.pointOf);
const cells = [];
for (let x = w; x < e; x += step) for (let y = s; y < n; y += step * 0.75) {
  const mid = [x + step / 2, y + step * 0.375];
  const km = Math.min(...ers.map((p) => osm.ops.distance(mid, p))) / 1000;
  cells.push({ type: "Feature", properties: { km: +km.toFixed(1) },
    geometry: { type: "Polygon", coordinates: [[[x, y], [x + step, y], [x + step, y + step * 0.75], [x, y + step * 0.75], [x, y]]] } });
}
show(osm.ops.within(cells, city), { name: "km to an ER", colorBy: "km" });
return show(er, { name: "emergency departments", color: "#b42318" });`,
  },
  {
    name: "A pub crawl, nearest first (Guelph)",
    code: `const town = await osm.area("Guelph");
const pubs = await osm.features({ area: town, tags: { amenity: ["pub", "bar"] } });
log(\`\${pubs.features.length} pubs and bars in Guelph\`);

// Start at the one nearest Guelph City Hall; then, each time, walk to the nearest not yet visited.
let here = [-80.2482, 43.5437], left = pubs.features.filter((f) => f.properties.name);
const stops = [], route = [here];
while (stops.length < 8 && left.length) {
  const [next] = osm.ops.nearest(here, left, 1).features;
  here = osm.ops.pointOf(next);
  stops.push({ ...next, geometry: { type: "Point", coordinates: here }, properties: { stop: stops.length + 1, name: next.properties.name, walk_m: next.properties._metres } });
  route.push(here);
  left = left.filter((f) => f.properties["@id"] !== next.properties["@id"]);
}
const km = stops.reduce((m, f) => m + f.properties.walk_m, 0) / 1000;
log(\`\${stops.length} stops, \${km.toFixed(1)} km on foot (as the crow flies)\`);
show([{ type: "Feature", properties: { name: "the crawl" }, geometry: { type: "LineString", coordinates: route } }], { name: "route", color: "#c2410c" });
return show(stops, { name: "stops", color: "#c2410c", label: "stop" });`,
  },
  {
    name: "Streets named after trees (Kitchener-Waterloo)",
    code: `// Streets named after trees, in Kitchener and Waterloo.
const TREES = { Maple: "#c2410c", Oak: "#7c5a2a", Pine: "#2f7a4d", Birch: "#8a919c", Cedar: "#a05a1c", Willow: "#6a9a3a", Elm: "#2a5db0", Spruce: "#1f5f5f", Cherry: "#b42357", Ash: "#6a4fa3" };
const q = { tags: { highway: ["residential", "living_street", "unclassified", "tertiary", "secondary", "primary"], name: "*" } };
const streets = [];
for (const town of ["Kitchener", "Waterloo, Ontario"]) streets.push(...(await osm.features({ ...q, area: await osm.area(town) })).features);

const found = [];
for (const [tree, color] of Object.entries(TREES)) {
  const word = new RegExp(\`\\\\b\${tree}\\\\b\`, "i");
  const named = osm.ops.where(streets, (f) => word.test(f.properties.name));
  const names = [...new Set(named.features.map((f) => f.properties.name))].sort();
  if (!names.length) continue;
  found.push({ tree, names });
  show(named, { name: tree, color });
}
log(\`\${streets.length} street pieces; these are named for trees:\`);
found.sort((a, b) => b.names.length - a.names.length);
for (const { tree, names } of found) log(\`\${tree} (\${names.length}): \${names.join(", ")}\`);`,
  },
  {
    name: "Golf courses that are just a dot (Ohio)",
    code: `// #420: golf courses mapped only as a point, for someone to draw.
const ohio = await osm.area("Ohio");
const golf = await osm.features({ area: ohio, tags: { leisure: "golf_course" } });
const dots = osm.ops.points(golf);
log(\`\${golf.features.length} golf courses, \${dots.features.length} just a dot\`);
show(golf, { name: "golf courses", color: "#8fbf8f" });
return dots;`,
  },
  {
    name: "Schools near main roads (Guelph)",
    code: `const town = await osm.area("Guelph");
const schools = await osm.features({ area: town, concept: "schools" });
const roads = await osm.features({ area: town, tags: { highway: ["motorway", "trunk", "primary"] } });
show(roads, { name: "main roads", color: "#888" });
// Within 300 m of one, from the school's middle: _metres and _nearest say which.
return osm.ops.near(schools, roads, 300);`,
  },
  {
    name: "Parks per neighbourhood (Guelph)",
    code: `const town = await osm.area("Guelph");
const hoods = await osm.areasIn(town);
const parks = await osm.features({ area: town, tags: { leisure: "park" } });
// Each neighbourhood with _count and _perKm2: coloured by how many.
return show(osm.ops.countBy(parks, hoods), { colorBy: "_count" });`,
  },
  {
    name: "The 5 pharmacies nearest Kitchener City Hall",
    code: `const hall = [-80.4887, 43.4516];
const k = await osm.area("Kitchener");
const pharmacies = await osm.features({ area: k, concept: "pharmacies" });
return osm.ops.nearest(hall, pharmacies, 5);`,
  },
  {
    name: "How many km of cycleways (Waterloo)",
    code: `const w = await osm.area("Waterloo, Ontario");
const ways = await osm.features({ area: w, tags: { highway: "cycleway" } });
show(ways, { name: "cycleways", color: "#2a7de1" });
const { count, metres } = osm.ops.measure(ways);
return { pieces: count, km: +(metres / 1000).toFixed(1) };`,
  },
  {
    name: "What would it read? (estimate before a query)",
    code: `const ontario = await osm.area("Ontario");
// Before reading: how much a query would download.
log(await osm.estimate({ area: ontario, concept: "cafes" }));
log(await osm.estimate({ area: ontario, tags: { leisure: "golf_course" } }));
// Past the 50 MB budget, a query stops and says so; give it its own to go on.
return osm.concept("groceries");`,
  },
  {
    name: "Places by name, from the name index",
    code: `const ontario = await osm.area("Ontario");
// From the name index: no tiles read, a few kB.
const parks = await osm.names.find("victoria park", { area: ontario });
log(await osm.names.traffic());
return parks;`,
  },
];
