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
    name: "Coffee territories (Toronto)",
    code: `// Coffee territories: every ~400 m square of a city, coloured by the coffee nearest it.
const city = await osm.area(input("City", "Toronto"));
const shops = await osm.features({ area: city, tags: { amenity: ["cafe", "fast_food"] } });
const CHAINS = { "Tim Hortons": "#c8102e", "Starbucks": "#00704a", "Second Cup": "#e6a700", "Independent cafes": "#6a4fa3" };
const whose = (f) => (f.properties.brand in CHAINS ? f.properties.brand : f.properties.amenity === "cafe" && !f.properties.brand ? "Independent cafes" : null);
const coffee = shops.features.filter(whose).map((f) => ({ at: osm.ops.pointOf(f), who: whose(f) }));
log(Object.keys(CHAINS).map((c) => \`\${c}: \${coffee.filter((s) => s.who === c).length}\`).join(" · "));

// The grid; each square's coffee is the nearest shop's (by its middle).
const [w, s, e, n] = city.bbox, step = 0.004, cells = [];
for (let x = w; x < e; x += step) for (let y = s; y < n; y += step * 0.72) {
  const mid = [x + step / 2, y + step * 0.36];
  let best = Infinity, who = null;
  for (const c of coffee) { const d = osm.ops.distance(mid, c.at); if (d < best) (best = d), (who = c.who); }
  cells.push({ type: "Feature", properties: { nearest: who, metres: Math.round(best) },
    geometry: { type: "Polygon", coordinates: [[[x, y], [x + step, y], [x + step, y + step * 0.72], [x, y + step * 0.72], [x, y]]] } });
}
const mine = osm.ops.within(cells, city).features;
for (const [chain, color] of Object.entries(CHAINS)) show(mine.filter((c) => c.properties.nearest === chain), { name: chain, color });
chart(Object.keys(CHAINS).map((c) => [c, Math.round((100 * mine.filter((m) => m.properties.nearest === c).length) / mine.length)]), { title: \`Share of \${city.name} (%) nearest to…\` });`,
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
    name: "The most crooked streets (Guelph)",
    code: `// The most crooked streets in a town: how far you drive, over how far you get.
const town = await osm.area(input("Town", "Guelph"));
const pieces = await osm.features({ area: town, tags: { highway: ["residential", "living_street", "unclassified", "tertiary", "secondary"], name: "*" } });

// A street comes in pieces: join those of a name that meet end to end, into lines.
const lines = new Map(); // name → [[lng, lat]…][]
for (const f of pieces.features) {
  // (One-way pieces are mostly halves of divided roads: joined, they double back.)
  if (f.geometry.type !== "LineString" || f.properties.oneway === "yes") continue;
  const list = lines.get(f.properties.name) || [];
  list.push([...f.geometry.coordinates]);
  lines.set(f.properties.name, list);
}
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
function join(list) {
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < list.length && !again; i++) for (let j = i + 1; j < list.length && !again; j++) {
      const a = list[i], b = list[j];
      const joined = same(a.at(-1), b[0]) ? [...a, ...b.slice(1)] : same(b.at(-1), a[0]) ? [...b, ...a.slice(1)]
        : same(a[0], b[0]) ? [...a.reverse(), ...b.slice(1)] : same(a.at(-1), b.at(-1)) ? [...a, ...b.reverse().slice(1)] : null;
      if (joined) list.splice(j, 1), (list[i] = joined), (again = true);
    }
  }
  return list;
}

const streets = [];
for (const [name, list] of lines) for (const line of join(list)) {
  const f = { type: "Feature", properties: { name }, geometry: { type: "LineString", coordinates: line } };
  const metres = osm.ops.measure([f]).metres, across = osm.ops.distance(line[0], line.at(-1));
  // Long enough to matter, and not a loop (whose ends meet: endlessly crooked).
  if (metres >= 400 && across >= 150) streets.push({ ...f, properties: { name, metres, across: Math.round(across), crooked: +(metres / across).toFixed(2) } });
}
streets.sort((a, b) => b.properties.crooked - a.properties.crooked);
chart(streets.slice(0, 12).map((f) => [f.properties.name, f.properties.crooked]), { title: "How many times farther you drive than you get" });
show(streets.slice(-10), { name: "the straightest 10", color: "#8a919c" });
return show(streets.slice(0, 10), { name: "the most crooked 10", color: "#c2410c" });`,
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
    name: "The commonest street names, by state or province",
    code: `// The commonest street names in a state or province (try "Vermont", "Nova Scotia", "Ontario").
const where = input("State or province", "Ohio");
const place = await osm.area(where);
if (!place) throw new Error(\`no place called "\${where}"\`);
const streets = await osm.features({ area: place, tags: { highway: ["residential", "living_street", "unclassified", "tertiary", "secondary", "primary", "trunk"], name: "*" }, budget: { bytes: 150e6 } });

// "East Main Street" is a Main Street. A street comes in pieces: count a name once per
// ~10 km square, so a number is about how many towns have one.
const plain = (n) => n.replace(/^(North|South|East|West|N|S|E|W)\\.? (?=\\S+ \\S)/, "");
const seen = new Set(), count = new Map();
// Numbered roads ("Highway 17", "County Road 12") aren't names anyone chose: left out.
const numbered = /\\b(Highway|Route|Road|Hwy|Interstate|I|US|SR|CR)[ -]\\d+/i;
for (const f of streets.features) {
  const [x, y] = osm.ops.pointOf(f), name = plain(f.properties.name);
  if (numbered.test(name)) continue;
  const key = \`\${name}|\${Math.floor(x * 10)}|\${Math.floor(y * 10)}\`;
  if (!seen.has(key)) seen.add(key), count.set(name, (count.get(name) || 0) + 1);
}
const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 20);
chart(top, { title: \`Commonest street names in \${place.name}\` });

// On the map: the top three.
const COLORS = ["#c2410c", "#2a5db0", "#2f7a4d"];
top.slice(0, 3).forEach(([name], i) => show(osm.ops.where(streets, (f) => plain(f.properties.name) === name), { name, color: COLORS[i] }));`,
  },
  {
    name: "King vs Queen vs Regina (the Maritimes)",
    code: `// King vs Queen vs Regina: royal street names, province by province.
const words = input("Names", "King, Queen, Regina, Prince, Princess, Victoria, Albert, George").split(/\\s*,\\s*/).filter(Boolean);
const places = input("Provinces", "Nova Scotia, New Brunswick, Prince Edward Island").split(/\\s*,\\s*/).filter(Boolean);
const highways = ["residential", "living_street", "unclassified", "tertiary", "secondary", "primary"];

const charts = [], onMap = [[], []];
for (const name of places) {
  const place = await osm.area(name);
  if (!place) { log(\`no place called "\${name}"\`); continue; }
  const streets = await osm.features({ area: place, tags: { highway: highways, name: "*" }, budget: { bytes: 150e6 } });
  // How many towns have one: a name counted once per ~10 km square, as a street comes in pieces.
  const rows = words.map((w) => {
    const word = new RegExp(\`^\${w}\\\\b\`, "i"), seen = new Set();
    for (const f of streets.features) {
      if (!word.test(f.properties.name)) continue;
      const [x, y] = osm.ops.pointOf(f);
      seen.add(\`\${f.properties.name}|\${Math.floor(x * 10)}|\${Math.floor(y * 10)}\`);
    }
    return [w, seen.size];
  });
  charts.push([place.name, rows]);
  // On the map: the first two names.
  onMap.forEach((list, i) => words[i] && list.push(...osm.ops.where(streets, (f) => new RegExp(\`^\${words[i]}\\\\b\`, "i").test(f.properties.name)).features));
}
onMap.forEach((list, i) => list.length && show(list, { name: words[i], color: ["#6a4fa3", "#c2410c"][i] }));
// One scale for all, so the bars compare.
const max = Math.max(...charts.flatMap(([, rows]) => rows.map(([, n]) => n)));
for (const [title, rows] of charts) chart(rows, { title, max });`,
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
