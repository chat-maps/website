// The SQL page's examples (sql.html): its Examples menu, by group, and its help's (help.js).
// Each: its label, its SQL, its budget in MB where it reads more than sql.js's BUDGET, and
// its parameters' values.
const K = "lon between -80.65 and -80.4 and lat between 43.38 and 43.53"; // (Kitchener-Waterloo)
export const EXAMPLES = [
  ["an address", `select number, street, city, lon, lat\nfrom addresses\nwhere number = '327' and street like 'northlake%'\n  and within(geom, 'Waterloo, Ontario')`],
  ["a crossing", `select a, b, lon, lat\nfrom crossings\nwhere a like 'king%' and b like 'university%'\n  and within(geom, 'Waterloo, Ontario')`],
  ["the nearest 35s", `select number, street, lon, lat\nfrom addresses\nwhere number = '35' and ${K}\norder by (lon + 80.52) * (lon + 80.52) + (lat - 43.46) * (lat - 43.46)\nlimit 20`],
  ["every address on a street", `select number, street, city, lon, lat\nfrom addresses\nwhere street = 'Northlake Drive' and within(geom, 'Waterloo, Ontario')\norder by cast(number as int)`],
  ["35 King Street, the planet over", `select number, street, city, lon, lat\nfrom addresses\nwhere number = '35' and street like 'king street%'`],
  ["Kitchener's commonest streets with a 35", `select street, count(*) as n\nfrom addresses\nwhere number = '35' and within(geom, 'Kitchener')\ngroup by street order by n desc limit 20`],
  ["a name", `select name, also, kind, lon, lat\nfrom names\nwhere also like 'egg fountain%' and within(geom, 'Waterloo, Ontario')`],
  ["Tim Hortons in Ontario, by kind", `select kind, count(*) as n\nfrom names\nwhere name like 'tim hortons%' and within(geom, 'Ontario')\ngroup by kind order by n desc`],
  ["any five Tim Hortons", `select name, kind, lon, lat\nfrom names\nwhere name like 'tim hortons%'\nlimit 5`],
  ["Kitchener's libraries, and where they are", `-- addr where the map gives one; else nearby: the mall it's in, or the streets it's near.\nselect name, addr, nearby, town\nfrom names\nwhere name like 'kitchener public library%'`],
  ["Tim Hortons in Ontario's malls", `select name, nearby, town\nfrom names\nwhere name like 'tim hortons%' and within(geom, 'Ontario')\n  and nearby like 'in %'\norder by town`],
  ["the best-known Waterloos", `select name, kind, popularity, size_m2, lon, lat\nfrom names\nwhere name = 'Waterloo'\norder by popularity desc limit 10`],
  ["every address numbered 1 (over budget)", `select count(*) as n\nfrom addresses\nwhere number = '1'`],
  ["35s within 300 m of Kitchener's Tim Hortons", `select n.addr as tims, a.number || ' ' || a.street as address, round(distance(n.geom, a.geom)) as metres\nfrom names n, addresses a\nwhere n.name = 'Tim Hortons' and within(n.geom, 'Kitchener')\n  and a.number = '35' and within(a.geom, around(n.geom, 300))\norder by metres`],
  ["Blue Mountain's runs, on the map", `select name, json_extract(tags, '$.piste:difficulty') as difficulty, shape\nfrom pois\nwhere kind = 'piste:type=downhill' and within(geom, 'The Blue Mountains')`],
  ["Kitchener's neighbourhoods with the most cafés", `select n.name, count(*) as cafes\nfrom pois n, pois c\nwhere n.kind = 'boundary=administrative' and has_tag(n.tags, 'admin_level=10')\n  and within(n.geom, 'Kitchener')\n  and c.kind = 'amenity=cafe' and within(c.geom, n.shape)\ngroup by n.name order by cafes desc limit 10`],
  // (A third item: its budget, in MB, where it reads more than BUDGET; a fourth, its
  // parameters' values.)
  ["libraries in each county of a province (9 MB)", `-- :province and :level: the boxes under the query.\n-- A left join: a county with no library has 0.\nselect c.name, count(l.osm) as libraries\nfrom pois c\nleft join pois l on l.kind = 'amenity=library' and within(l.geom, c.shape)\nwhere c.kind = 'boundary=administrative' and within(c.geom, :province)\n  and has_tag(c.tags, 'admin_level=' || :level)\ngroup by c.name order by libraries desc`, 10, { ":province": "Ontario", ":level": "6" }],
  ["Kitchener's neighbourhoods with no playground", `select n.name, count(p.osm) as playgrounds, n.shape\nfrom pois n\nleft join pois p on p.kind = 'leisure=playground' and within(p.geom, n.shape)\nwhere n.kind = 'boundary=administrative' and has_tag(n.tags, 'admin_level=10')\n  and within(n.geom, 'Kitchener')\ngroup by n.name having playgrounds = 0 order by n.name`],
  ["Ontario's Tim Hortons with no opening hours (6 MB)", `-- Tim Hortons is mapped as a café or as fast food: both. Its osm id links to it on\n-- openstreetmap.org, to add the hours.\nselect name, osm, json_extract(tags, '$.addr:city') as city, lon, lat from (\n  select * from pois where kind = 'amenity=cafe' and has_tag(tags, 'brand=Tim Hortons') and within(geom, 'Ontario')\n  union all\n  select * from pois where kind = 'amenity=fast_food' and has_tag(tags, 'brand=Tim Hortons') and within(geom, 'Ontario')\n)\nwhere json_extract(tags, '$.opening_hours') is null\norder by city nulls last`, 10],
  ["Waterloo's longest streets", `-- road_length: a divided road's two carriageways counted once. (Two streets of one\n-- name would be one here, and a way that leaves Waterloo counts whole.)\nselect name, round(road_length(collect(shape))) as metres, collect(shape) as shape\nfrom pois\nwhere kind like 'highway=%' and name is not null and within(geom, 'Waterloo, Ontario')\n  and json_extract(tags, '$.highway') in ('primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'trunk')\ngroup by name order by metres desc limit 10`],
  ["Waterloo's biggest parks", `select name, round(area(shape)) as m2, centroid(shape) as centre, shape\nfrom pois\nwhere kind = 'leisure=park' and within(geom, 'Waterloo, Ontario')\norder by m2 desc limit 10`],
  ["Kitchener's cafés, by cuisine", `select json_extract(tags, '$.cuisine') as cuisine, count(*) as n\nfrom pois\nwhere kind = 'amenity=cafe' and within(geom, 'Kitchener')\ngroup by cuisine order by n desc`],
  ["ski runs at Blue Mountain, by difficulty", `-- A run may be drawn as several ways: count its name once.\nselect json_extract(tags, '$.piste:difficulty') as difficulty,\n  count(distinct coalesce(name, osm)) as runs, count(*) as ways\nfrom pois\nwhere kind = 'piste:type=downhill' and within(geom, 'The Blue Mountains')\ngroup by difficulty order by runs desc`],
  ["Waterloo homes more than 800 m from a bus stop (9 MB)", `-- Homes from pois (addresses has no osm id): each links to it on openstreetmap.org.\n-- The stops around each are read once, then from memory.\nselect json_extract(h.tags, '$.addr:housenumber') || ' ' || json_extract(h.tags, '$.addr:street') as address,\n  h.osm, h.lon, h.lat\nfrom pois h\nwhere h.kind like 'addr:housenumber=%' and within(h.geom, 'Waterloo, Ontario')\n  and not exists (select 1 from pois s where s.kind = 'highway=bus_stop' and within(s.geom, around(h.geom, 800)))\norder by address`, 20],
  ["how far Waterloo homes are from a bus stop, as a chart (9 MB)", `-- Each home's nearest stop (nearest(): within 2 km, else none), then the share of homes\n-- within each 50 m: a cumulative distribution. A result of numbers by numbers, in order, is charted.\nwith d as materialized (\n  select n.distance as m\n  from pois h left join nearest('highway=bus_stop', h.geom) n\n  where h.kind like 'addr:housenumber=%' and within(h.geom, 'Waterloo, Ontario')\n),\nb as (select cast(m / 50 as int) * 50 + 50 as metres, count(*) as n from d where m is not null group by 1)\nselect metres, round(100.0 * sum(n) over (order by metres) / (select count(*) from d), 1) as "% of homes"\nfrom b order by metres`, 20],
  ["Kitchener's commonest amenities", `-- From the map's data's counts, a tile at a time: count an estimate (a tile partly in\n-- Kitchener counts its part), between least and most.\nselect value, count, least, most\nfrom tag_counts\nwhere key = 'amenity' and within(geom, 'Kitchener')\norder by count desc limit 20`],
  ["Toronto's cuisines", `select value as cuisine, count\nfrom tag_counts\nwhere key = 'cuisine' and within(geom, 'Toronto')\norder by count desc limit 20`],
  ["the whole planet, by town (2.5 MB)", `select town, count(*) as n\nfrom names\nwhere name like 'tim hortons%'\ngroup by town order by n desc limit 20`],
];
// The examples menu's groups, by label (anything not named: "Map features").
export const GROUPS = ["Addresses", "Names", "Map features", "Tag counts", "Joins", "Charts"];
export const GROUP = {
  "an address": "Addresses", "a crossing": "Addresses", "the nearest 35s": "Addresses", "every address on a street": "Addresses",
  "35 King Street, the planet over": "Addresses", "Kitchener's commonest streets with a 35": "Addresses", "every address numbered 1 (over budget)": "Addresses",
  "a name": "Names", "Tim Hortons in Ontario, by kind": "Names", "any five Tim Hortons": "Names", "the whole planet, by town (2.5 MB)": "Names",
  "Kitchener's libraries, and where they are": "Names", "Tim Hortons in Ontario's malls": "Names", "the best-known Waterloos": "Names",
  "35s within 300 m of Kitchener's Tim Hortons": "Joins", "Kitchener's neighbourhoods with the most cafés": "Joins", "libraries in each county of a province (9 MB)": "Joins",
  "Kitchener's neighbourhoods with no playground": "Joins", "Waterloo homes more than 800 m from a bus stop (9 MB)": "Joins",
  "how far Waterloo homes are from a bus stop, as a chart (9 MB)": "Charts",
  "Kitchener's commonest amenities": "Tag counts", "Toronto's cuisines": "Tag counts",
};
