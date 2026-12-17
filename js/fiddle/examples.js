// SPDX-License-Identifier: AGPL-3.0-only
// osmfiddle's examples (#423): each runs as it is, against the planet.

export const EXAMPLES = [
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
