// The SQL page's examples, shown in its help (help.js PAGE_EXAMPLES). Each: its label, a
// caption (what it shows; prose, not a comment in the SQL), what its result shows besides a
// table (shows: "map" or "chart", a badge), its budget in MB where it reads more than sql.js's
// BUDGET, and its parameters' values.
export const EXAMPLES = [
  {
    label: "Kitchener's parks, on the map",
    caption: "Rows with a shape, or a lon and lat, are drawn on the map. Click one to see its row.",
    shows: "map",
    sql: `select name, shape
from pois
where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener')`,
  },
  {
    label: "an address",
    shows: "map",
    sql: `select address, lon, lat
from pois
where address match '327 northlake dr waterloo'`,
  },
  {
    label: "every street that crosses Weber",
    shows: "map",
    sql: `with weber as (
  select collect(shape) as shape from pois
  where tags ->> 'highway' is not null and name like 'weber street%'
    and within(geom, 'Region of Waterloo')
)
select r.name, collect(r.shape) as shape
from weber, pois r
where r.tags ->> 'highway' is not null and r.name not like 'weber street%'
  and intersects(r.shape, weber.shape)
group by r.name order by r.name`,
  },
  {
    label: "…then as points: where streets meet Weber",
    shows: "map",
    sql: `with weber as (
  select osm, shared_nodes from pois
  where tags ->> 'highway' is not null and name like 'weber street%'
    and within(geom, 'Region of Waterloo')
)
select distinct r.name, json_object('type', 'Point', 'coordinates', json(a.value)) as geom
from weber w
join pois r on shared_node_count(w.osm, r.osm) > 0
join json_each(w.shared_nodes) a
join json_each(r.shared_nodes) b on a.value = b.value
where r.tags ->> 'highway' is not null and r.name not like 'weber street%'
order by r.name`,
  },
  {
    label: "every address on a street",
    shows: "map",
    sql: `select address, lon, lat
from pois
where address match 'northlake drive waterloo'
order by cast(tags ->> 'addr:housenumber' as int)`,
  },
  {
    label: "every 10 King Street in Toronto",
    shows: "map",
    sql: `select address, lon, lat
from pois
where address match '10 king st' and within(geom, 'Toronto, Ontario')`,
  },
  {
    label: "a name",
    shows: "map",
    sql: `select name, any_name, lon, lat
from pois
where any_name match 'egg fountain' and within(geom, 'Waterloo, Ontario')`,
  },
  {
    label: "Canadian Tire in Ontario, by kind",
    caption: "One name, many kinds: the stores, their gas bars, their garages.",
    sql: `select osm_summary(tags) as kind, count(*) as n
from pois
where name match 'canadian tire' and within(geom, 'Ontario')
group by kind order by n desc`,
  },
  {
    label: "Kitchener's Tim Hortons, the slow way",
    caption: "`addr:city` is checked after reading, so every Tim Hortons on the planet is read to keep Kitchener's.",
    sql: `select name, tags ->> 'addr:street' as street
from pois
where name match 'tim hortons' and tags ->> 'addr:city' = 'Kitchener'`,
  },
  {
    label: "Kitchener's Tim Hortons, the quick way",
    caption: "`within()` decides what's read: only the Tim Hortons near Kitchener, for a fraction of the reading.",
    sql: `select name, tags ->> 'addr:street' as street
from pois
where name match 'tim hortons' and within(geom, 'Kitchener')`,
  },
  {
    label: "any five Tim Hortons",
    shows: "map",
    sql: `select name, lon, lat
from pois
where name match 'tim hortons'
limit 5`,
  },
  {
    label: "public libraries in the Region of Waterloo",
    shows: "map",
    sql: `select name, geom
from pois
where name match 'public library' and within(geom, 'Region of Waterloo')`,
  },
  {
    label: "the best-known Waterloos",
    shows: "map",
    sql: `select name, osm_summary(tags) as kind, popularity, area(shape) as size_m2, lon, lat
from pois
where name = 'Waterloo'
order by popularity desc limit 10`,
  },
  {
    label: "Drawing the shape of Canada",
    caption: "`outline()` returns GeoJSON of the shape of a place, which can be rendered on the map as the special column `shape`.",
    shows: "map",
    sql: `select outline('Canada') as shape`,
  },
  {
    label: "how many homes are within 500 m of each ION station",
    caption: "`around()` takes a point and a distance: each station's homes are those `within()` its 500 m, and `outline()` draws the circle. The kind of count a city plans new housing by.",
    shows: "map",
    budget: 20,
    sql: `select s.name, count(h.osm) as homes, outline(around(s.geom, 500)) as shape,
  count(h.osm) as label, 0.3 as opacity
from pois s
join pois h on h.tags ->> 'addr:housenumber' is not null and within(h.geom, around(s.geom, 500))
where s.tags ->> 'railway' = 'station' and has_tag(s.tags, 'station=light_rail')
  and within(s.geom, 'Region of Waterloo')
group by s.osm order by homes desc`,
  },
  {
    label: "playgrounds within 200 m of the Iron Horse Trail",
    caption: "`dwithin()` measures to a line's nearest point, so a playground counts wherever it is along the trail, not only near its middle.",
    shows: "map",
    sql: `with layer_trail as (select shape from pois where osm = 'r9483390')
select 'playgrounds' as layer, c.name, c.shape
from pois c, layer_trail t
where c.tags ->> 'leisure' = 'playground' and within(c.geom, 'Kitchener')
  and dwithin(c.geom, t.shape, 200)`,
  },
  {
    label: "dams and weirs on the Grand River",
    caption: "The river is drawn too, as its CTE's name starts with `layer_`. It isn't a row of the results.",
    shows: "map",
    sql: `with layer_river as (select shape from pois where osm = 'r6885946')
select d.osm, d.name, d.geom
from pois d, layer_river r
where d.tags ->> 'waterway' in ('dam', 'weir') and dwithin(d.geom, r.shape, 100)`,
  },
  {
    label: "ski runs in The Blue Mountains, on the map",
    caption: "Each run in its difficulty's colour, as the hill's signs have them.",
    shows: "map",
    sql: `select name, json_extract(tags, '$.piste:difficulty') as difficulty, shape,
  case json_extract(tags, '$.piste:difficulty')
    when 'novice' then 'green' when 'easy' then 'green' when 'intermediate' then 'blue'
    else 'black' end as color
from pois
where tags ->> 'piste:type' = 'downhill' and within(geom, 'The Blue Mountains')`,
  },
  {
    label: "Kitchener's neighbourhoods with the most cafés",
    sql: `select n.name, count(*) as cafes
from pois n, pois c
where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=10')
  and within(n.geom, 'Kitchener') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
  and c.tags ->> 'amenity' = 'cafe' and within(c.geom, n.shape)
group by n.osm order by cafes desc limit 10`,
  },
  {
    label: "Kitchener's neighbourhoods with no playground",
    shows: "map",
    sql: `select n.name, count(p.osm) as playgrounds, n.shape
from pois n
left join pois p on p.tags ->> 'leisure' = 'playground' and within(p.geom, n.shape)
where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=10')
  and within(n.geom, 'Kitchener') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
group by n.osm having playgrounds = 0 order by n.name`,
  },
  {
    label: "the bus routes that stop at Kitchener's Central Station",
    caption: "A route's members are its stops (and the roads it runs along): `json_each` lists them.",
    sql: `select distinct json_extract(r.tags, '$.ref') as route, r.name
from pois s, pois r, json_each(r.members) m
where s.tags ->> 'highway' = 'bus_stop' and s.name = 'Central Station' and within(s.geom, 'Kitchener')
  and r.tags ->> 'route' = 'bus' and within(r.geom, 'Region of Waterloo')
  and m.value ->> 'osm' = s.osm
order by cast(route as int)`,
  },
  // (The relations page's: Claude's rough drafts of the labels and captions, for Colin to rewrite.)
  {
    label: "a TGV line by its OSM id, with no box",
    caption: "`osm = 'r…'` finds a relation anywhere, with no tag or box.",
    shows: "map",
    sql: `select name, osm, round(line_length(shape) / 1000) as km, json_array_length(members) as members, shape
from pois
where osm = 'r5936749'`,
  },
  {
    label: "…then its members: the TGV line's two routes",
    caption: "`json_each(members)` lists a relation's members; joining on `osm` reads each, here a relation of its own.",
    shows: "map",
    sql: `select route.name, route.osm, round(line_length(route.shape) / 1000) as km,
  json_array_length(route.members) as members, route.shape
from pois line, json_each(line.members) m, pois route
where line.osm = 'r5936749' and route.osm = m.value ->> 'osm'`,
  },
  {
    label: "ION's stops, in order",
    caption: "Members keep their order and their role. A member that isn't a relation needs its kind and a box, as any other.",
    shows: "map",
    sql: `select row_number() over (order by m.key) as n, stop.name, stop.lon, stop.lat
from pois ion, json_each(ion.members) m, pois stop
where ion.osm = 'r6885375' and m.value ->> 'role' = 'stop'
  and stop.tags ->> 'public_transport' = 'stop_position' and within(stop.geom, 'Region of Waterloo')
  and stop.osm = m.value ->> 'osm'
order by m.key`,
  },
  {
    label: "the routes that serve Kitchener's Central Station, by its parents",
    caption: "`parents` goes the other way: the relations a feature is in. Each is found by its id, with no box.",
    sql: `select distinct json_extract(r.tags, '$.ref') as route, r.name
from pois s, json_each(s.parents) p, pois r
where s.tags ->> 'highway' = 'bus_stop' and s.name = 'Central Station' and within(s.geom, 'Kitchener')
  and r.osm = p.value
order by cast(route as int)`,
  },
  {
    label: "Switzerland, from its boundary",
    caption: "A boundary is a relation too: its shape is put together from its members.",
    shows: "map",
    sql: `select name, osm, round(area(shape) / 1e6) as km2, json_array_length(members) as members, shape
from pois
where osm = 'r51701'`,
  },
  {
    label: "Paris cafés with outdoor seating",
    shows: "map",
    sql: `select name, lon, lat
from pois
where tags ->> 'amenity' = 'cafe' and has_tag(tags, 'outdoor_seating=yes')
  and within(geom, 'Paris, France')`,
  },
  {
    label: "Waterloo's longest streets",
    caption: "`road_length()` counts a divided road's two carriageways once. (Two streets of one name would be one here, and a way that leaves Waterloo counts whole.)",
    shows: "map",
    sql: `select name, round(road_length(collect(shape))) as metres, collect(shape) as shape
from pois
where tags ->> 'highway' is not null and name is not null and within(geom, 'Waterloo, Ontario')
  and json_extract(tags, '$.highway') in ('primary', 'secondary', 'tertiary', 'residential', 
    'unclassified', 'trunk')
group by name order by metres desc limit 10`,
  },
  {
    label: "dead ends in Waterloo",
    caption: "Roads that meet have the same point in their shapes. An end that's on only one road is a dead end.",
    shows: "map",
    budget: 20,
    sql: `with points as (
  select name, tags ->> 'highway' as kind, p.value as node,
    p.key in (0, json_array_length(shape, '$.coordinates') - 1) as is_end
  from pois, json_each(shape, '$.coordinates') p
  where tags ->> 'highway' is not null and osm like 'w%' and intersects(shape, 'Waterloo, Ontario')
)
select name, node ->> 0 as lon, node ->> 1 as lat from points
group by node
having count(*) = 1 and is_end and kind in ('residential', 'tertiary', 'unclassified')
  -- (A road that's partly in Waterloo may end outside it.)
  and within(json_object('type', 'Point', 'coordinates', json(node)), 'Waterloo, Ontario')`,
  },
  {
    label: "where roads cross railways in Kitchener",
    caption: "A road and a railway that share a point. Many are tagged [`railway=level_crossing`](https://wiki.openstreetmap.org/wiki/Tag:railway%3Dlevel_crossing) in OSM, but not all of them.",
    shows: "map",
    sql: `with roads as materialized (
  select name, p.value as node from pois, json_each(shared_nodes) p
  where tags ->> 'highway' in ('trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'service')
    and intersects(shape, 'Kitchener')
), rails as materialized (
  select name, p.value as node from pois, json_each(shared_nodes) p
  where tags ->> 'railway' in ('rail', 'light_rail') and intersects(shape, 'Kitchener')
)
select node ->> 0 as lon, node ->> 1 as lat, group_concat(distinct r.name) as road, group_concat(distinct t.name) as railway
from roads r join rails t using (node)
group by node`,
  },


  {
    label: "Waterloo's biggest parks",
    shows: "map",
    sql: `select name, round(area(shape)) as m2, centroid(shape) as centre, shape
from pois
where tags ->> 'leisure' = 'park' and within(geom, 'Waterloo, Ontario')
order by m2 desc limit 10`,
  },
  {
    label: "what tags Kitchener's cafés have",
    caption: "Use `json_each` to unroll an object's tags for further analysis.",
    sql: `select j.key, count(*) as n
from pois, json_each(pois.tags) j
where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener')
group by j.key order by n desc`,
  },
  {
    label: "Kitchener's cafés, by cuisine",
    sql: `select json_extract(tags, '$.cuisine') as cuisine, count(*) as n
from pois
where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener')
group by cuisine order by n desc`,
  },
  {
    label: "ski runs in The Blue Mountains, by ski area and difficulty",
    caption: "Named runs, each in the ski area whose outline it's in. A run may be drawn as several ways, graded differently along it: each counts once, at its hardest grade.",
    sql: `with runs as (
  select a.osm as area, a.name as ski_area, r.name as run,
    max(case r.tags ->> 'piste:difficulty' when 'novice' then 1 when 'easy' then 1
      when 'intermediate' then 2 when 'advanced' then 3 when 'expert' then 3 end) as level
  from pois a, pois r
  where a.tags ->> 'landuse' = 'winter_sports' and within(a.geom, 'The Blue Mountains')
    and r.tags ->> 'piste:type' = 'downhill' and within(r.geom, a.shape) and r.name is not null
  group by area, run
)
select ski_area, count(*) as runs, sum(level = 1) as green, sum(level = 2) as blue,
  sum(level = 3) as black, sum(level is null) as unrated
from runs
group by area order by runs desc`,
  },
  {
    label: "fast food in the map's view",
    shows: "map",
    params: { ":viewport": "8.34,48.97,8.46,49.03" },
    sql: `select name, lon, lat from pois
where tags ->> 'amenity' = 'fast_food' and within(geom, :viewport)`,
  },
  {
    label: "homes in a place more than a walk from a bus stop",
    caption: "Fill in your own `:place` and `:metres` in the boxes under the query. Homes from `pois`: each links to it on openstreetmap.org.",
    shows: "map",
    budget: 20,
    params: {":place":"Waterloo, Ontario",":metres":"800"},
    sql: `select json_extract(h.tags, '$.addr:housenumber') || ' '
    || json_extract(h.tags, '$.addr:street') as address,
  h.osm, h.lon, h.lat
from pois h
left join nearest('highway=bus_stop', h.geom, 1, :metres) n
where h.tags ->> 'addr:housenumber' is not null and within(h.geom, :place)
  and n.osm is null
order by address`,
  },
  {
    label: "Kitchener's cafés, each with its nearest bus stop and its routes",
    sql: `select h.name, h.osm, n.name as stop, json_extract(n.tags, '$.route_ref') as routes,
  round(n.distance) as metres
from pois h left join nearest('highway=bus_stop', h.geom) n
where h.tags ->> 'amenity' = 'cafe' and within(h.geom, 'Kitchener')
order by metres`,
  },
  {
    label: "how far Waterloo homes are from a bus stop, as a chart",
    caption: "Each home's nearest stop (`nearest()`: within 2 km, else none), then the share of homes within each 50 m: a cumulative distribution. A result of numbers by numbers, in order, is charted.",
    shows: "chart",
    budget: 20,
    sql: `with d as materialized (
  select n.distance as m
  from pois h left join nearest('highway=bus_stop', h.geom) n
  where h.tags ->> 'addr:housenumber' is not null and within(h.geom, 'Waterloo, Ontario')
),
b as (
  select cast(m / 50 as int) * 50 + 50 as metres, count(*) as n
  from d where m is not null group by 1
)
select metres,
  round(100.0 * sum(n) over (order by metres) / (select count(*) from d), 1) as "% of homes"
from b order by metres`,
  },
  {
    label: "Kitchener in a grid: how far each spot is from a supermarket",
    caption: "`with recursive` makes rows that aren't in the data: here, a point every 300 m across Kitchener's box (from its outline), kept if it's inside Kitchener. Each then finds its nearest supermarket. Change the place or the metres in `p`.",
    shows: "map",
    sql: `with recursive
  -- The place, and the grid's cell in metres.
  p(place, metres) as (select 'Kitchener', 300),
  -- The place's box, from its outline's corners, and the cell in degrees there.
  box as (
    select min(value ->> '$[0]') as w, min(value ->> '$[1]') as s, max(value ->> '$[0]') as e, max(value ->> '$[1]') as n,
      metres / 111320.0 as dy, metres / 111320.0 / cos(radians(avg(value ->> '$[1]'))) as dx, place
    from p, json_tree(outline(p.place))
    where type = 'array' and json_type(value, '$[0]') in ('real', 'integer')
  ),
  xs(x) as (select w from box union all select x + dx from xs, box where x < e),
  ys(y) as (select s from box union all select y + dy from ys, box where y < n),
  grid as (
    select x, y, dx, dy, json_object('type', 'Point', 'coordinates', json_array(x, y)) as geom
    from xs, ys, box
    where within(json_object('type', 'Point', 'coordinates', json_array(x, y)), place)
  )
select round(m.distance) as metres,
  json_object('type', 'Polygon', 'coordinates', json_array(json_array(
    json_array(x - dx / 2, y - dy / 2), json_array(x + dx / 2, y - dy / 2), json_array(x + dx / 2, y + dy / 2),
    json_array(x - dx / 2, y + dy / 2), json_array(x - dx / 2, y - dy / 2)))) as shape,
  case when m.distance < 1000 then 'under 1 km' when m.distance < 2000 then '1–2 km' else '2 km or more' end as layer,
  case when m.distance < 1000 then '#16a34a' when m.distance < 2000 then '#fbbf24' else '#dc2626' end as color,
  0.5 as opacity
from grid left join nearest('shop=supermarket', grid.geom) m`,
  },
  {
    label: "a brewery crawl across the Region of Waterloo, the nearest one next",
    caption: "Fill in your own `:place`. `with recursive` as a loop: start at the westernmost brewery, then each step goes to the nearest not yet visited (`seen`). Nearest-next isn't the shortest tour: see its last legs.",
    shows: "map",
    params: {":place":"Region of Waterloo"},
    sql: `with recursive
  -- The breweries, read once (each once: a brewery may have both tags).
  b as materialized (
    select osm, name, geom, lon, lat from pois
    where (tags ->> 'craft' = 'brewery' or tags ->> 'microbrewery' = 'yes') and within(geom, :place)
    group by osm
  ),
  -- From the westernmost, each step the nearest one not yet visited.
  crawl(step, osm, name, geom, lon, lat, seen, metres) as (
    select 1, osm, name, geom, lon, lat, ',' || osm || ',', 0 from (select * from b order by lon limit 1)
    union all
    select c.step + 1, n.osm, n.name, n.geom, n.lon, n.lat, c.seen || n.osm || ',', c.metres + distance(c.geom, n.geom)
    from crawl c, b n
    where n.osm = (select osm from b where instr(c.seen, ',' || osm || ',') = 0 order by distance(c.geom, b.geom) limit 1)
  )
select step || '. ' || name as label, round(metres / 1000, 1) as km, geom as shape, 'breweries' as layer, '#b45309' as color
from crawl
union all
select null, round(max(metres) / 1000, 1),
  json_object('type', 'LineString', 'coordinates', json_group_array(json_array(lon, lat))),
  'the crawl', '#2563eb'
from (select * from crawl order by step)
`,
  },
  {
    label: "Waterloo addresses with nonexistent streets",
    caption: "Inspect addresses from `pois`, so that we can link back to OSM for fixing. Surface objects who seem to refer to a non-existent street in the surrounding city.",
    shows: "map",
    budget: 20,
    sql: `select json_extract(a.tags, '$."addr:housenumber"') as number,
  json_extract(a.tags, '$."addr:street"') as street, a.osm, a.lon, a.lat
from pois a
where a.tags ->> 'addr:housenumber' is not null and within(a.geom, 'Waterloo, Ontario')
  and has_tag(a.tags, 'addr:street')
  and not exists (select 1 from pois s
    where s.tags ->> 'highway' is not null and intersects(s.shape, 'Waterloo, Ontario')
      and s.name = json_extract(a.tags, '$."addr:street"'))
order by street, number`,
  },
  {
    label: "how far you can bike from home without crossing a busy road",
    caption: "Fill in your own `:home` and `:place`. `with recursive` spreads from the point of a street nearest your home to every point reachable by quiet streets.",
    shows: "map",
    params: {":home":"327 Northlake Drive",":place":"Waterloo, Ontario",":busy":"secondary",":metres":"1500"},
    sql: `with recursive
  home as materialized (
    select geom from pois
    where address match :home and within(geom, :place)
    limit 1
  ),
  -- Roads, biggest first: busy is :busy and every one bigger.
  roads(kind, rank) as (values ('highway=trunk', 1), ('highway=primary', 2), ('highway=secondary', 3), ('highway=tertiary', 4)),
  ways as materialized (
    select osm, 'highway=' || (tags ->> 'highway') as kind, name, shape from home, pois
    where tags ->> 'highway' in ('residential', 'living_street', 'service', 'footway',
        'path', 'cycleway', 'unclassified',
        'tertiary', 'secondary', 'primary', 'trunk')
      and within(pois.geom, around(home.geom, :metres))
    group by osm
  ),
  busy as materialized (
    select ways.* from ways join roads using (kind)
    where rank <= (select rank from roads where kind = 'highway=' || :busy)
  ),
  -- Every point on a busy road: you'd have to cross it there.
  stop as materialized (select distinct p.value as node from busy, json_each(busy.shape, '$.coordinates') p),
  -- Each step from a quiet way's point to its next, both ways round.
  step as materialized (
    select w.osm, p.value as a, lead(p.value) over (partition by w.osm order by p.key) as b
    from ways w, json_each(w.shape, '$.coordinates') p where w.osm not in (select osm from busy)
  ),
  links as materialized (
    select a, b, osm from step where b is not null
    union all
    select b, a, osm from step where b is not null
  ),
  -- From home's nearest point, every point one step on, up to a busy road.
  reach(node) as (
    select * from (select a from links join ways using (osm), home
      where a not in (select node from stop) order by distance(home.geom, shape) limit 1)
    union
    select l.b from reach r join links l on l.a = r.node where l.b not in (select node from stop)
  )
-- Each step out of a point reached, a way's together.
select 'reachable' as layer, '#16a34a' as color, w.name,
  collect(json_object('type', 'LineString', 'coordinates', json_array(json(l.a), json(l.b)))) as shape
from reach r join links l on l.a = r.node join ways w on w.osm = l.osm
group by w.osm
union all
select 'busy roads', '#dc2626', name, shape from busy
union all
select 'home', '#111827', null, geom from home`,
  },
  {
    label: "Kitchener's commonest amenities",
    sql: `select tags ->> 'amenity' as amenity, count(*) as n
from pois
where tags ->> 'amenity' is not null and within(geom, 'Kitchener')
group by amenity
order by n desc limit 20`,
  },
  {
    label: "…then list one of them: Kitchener's places of worship",
    shows: "map",
    sql: `select name, json_extract(tags, '$.religion') as religion, lon, lat
from pois
where tags ->> 'amenity' = 'place_of_worship' and within(geom, 'Kitchener')
order by religion nulls last`,
  },
  {
    label: "Kitchener's parks and bus stops, in its boundary",
    caption: "Three queries joined with `union all`, one per layer. Each part needs the same number of columns: `null` fills the gaps. An `opacity` of 0 draws the boundary as an outline only, and a `size` of 3 draws the stops smaller.",
    shows: "map",
    sql: `select 'Kitchener' as name, 'boundary' as layer, '#6b7280' as color, 0 as opacity, null as size, outline('Kitchener') as shape
union all
select name, 'parks', 'green', null, null, shape
from pois where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener')
union all
select name, 'bus stops', 'blue', null, 3, geom
from pois where tags ->> 'highway' = 'bus_stop' and within(geom, 'Kitchener')`,
  },
  {
    label: "the London Underground",
    caption: "Each line drawn with its `colour`. Click one to see all its tags.",
    shows: "map",
    sql: `select name, shape, tags, tags ->> 'colour' as color
from pois
where tags ->> 'route' = 'subway'
  and within(geom, 'London, England')`,
  },
  {
    label: "cafés in each Paris arrondissement",
    caption: "A choropleth, using OSM's boundary data.",
    shows: "map",
    sql: `with n as (
  select n.osm, n.name, count(p.osm) as cafes, n.shape
  from pois n
  left join pois p on p.tags ->> 'amenity' = 'cafe' and within(p.geom, n.shape)
  where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=9')
    and within(n.geom, 'Paris, France') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
  group by n.osm
)
select name, cafes, shape, cafes as label, 0.6 as opacity,
  case when cafes < 100 then '#fde68a' when cafes < 150 then '#f59e0b' else '#92400e' end as color
from n order by cafes desc`,
  },
  {
    label: "Kitchener's neighbourhoods, coloured by their playgrounds",
    caption: "A choropleth: a `case` picks each area's `color`, and `label` writes its count on it. Only areas count as neighbourhoods: the boundary's own ways are lines.",
    shows: "map",
    sql: `with n as (
  select n.osm, n.name, count(p.osm) as playgrounds, n.shape
  from pois n
  left join pois p on p.tags ->> 'leisure' = 'playground' and within(p.geom, n.shape)
  where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=10')
    and within(n.geom, 'Kitchener') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
  group by n.osm
)
select name, playgrounds, shape,
  case when playgrounds = 0 then '#dc2626' when playgrounds < 4 then '#86efac' else '#15803d' end as color,
  0.6 as opacity, playgrounds as label
from n order by name`,
  },
  {
    label: "what drains into the Grand River",
    caption: "OSM's topology tracks the way a stream flows. `with recursive` finds all the streams upstream from the Grand.",
    shows: "map",
    sql: `with recursive
  -- The rivers and streams around the Grand. OSM draws each the way it flows.
  ways as materialized (
    select osm, name, shape, shape ->> '$.coordinates[#-1]' as mouth
    from pois
    where tags ->> 'waterway' in ('river', 'stream') and osm like 'w%'
      and lon between -81 and -79.5 and lat between 42.8 and 44.25
  ),
  points as materialized (select p.value as point, osm from ways, json_each(shape, '$.coordinates') p),
  -- One whose last point is on another drains into it.
  drains as materialized (
    select ways.osm, name, points.osm as into_osm from ways join points on point = mouth and points.osm <> ways.osm
  ),
  -- Up from the Grand, each keeping the name of the tributary it's part of.
  basin(osm, tributary) as (
    select osm, 'Grand River' from ways where name like 'Grand River%'
    union
    select d.osm, iif(tributary = 'Grand River', coalesce(d.name, '(unnamed)'), tributary)
    from basin b join drains d on into_osm = b.osm
    where d.name is null or d.name not like 'Grand River%'
  ),
  tributaries as (
    select tributary, count(*) as streams, round(sum(line_length(shape)) / 1000) as km, collect(shape) as shape
    from (select osm, min(tributary) as tributary from basin group by osm) join ways using (osm)
    group by tributary
  )
select tributary, streams, km, shape,
  case when tributary = 'Grand River' or row_number() over (order by km desc) <= 7 then tributary else 'others' end as layer,
  iif(tributary = 'Grand River', 4, 1) as size
from tributaries
order by size desc, km desc`,
  },
  {
    label: "Waterloo's parks, their nearest bus stops, and the routes that stop there",
    caption: "Each step a `with`: the parks, each one's nearest stop, then the routes those stops are on. Each is drawn, as its name starts with `layer_`. A line from each park to its stop is made with `json_object`: any GeoJSON a query makes can be drawn.",
    shows: "map",
    sql: `with layer_parks as (
  select osm, name, lon, lat, geom, shape from pois
  where tags ->> 'leisure' = 'park' and name is not null and within(geom, 'Waterloo, Ontario')
), layer_nearest_stops as (
  select p.name as park, p.lon as plon, p.lat as plat, s.osm, s.name, s.lon, s.lat, s.geom
  from layer_parks p, nearest('highway=bus_stop', p.geom) s
), layer_bus_routes as (
  select distinct r.osm, json_extract(r.tags, '$.ref') as ref, r.shape
  from (select distinct osm from layer_nearest_stops) s, pois r, json_each(r.members) m
  where r.tags ->> 'route' = 'bus' and within(r.geom, 'Region of Waterloo') and m.value ->> 'osm' = s.osm
)
select park, name as stop, 'park to stop' as layer,
  json_object('type', 'LineString', 'coordinates', json_array(json_array(plon, plat), json_array(lon, lat))) as shape
from layer_nearest_stops`,
  },
  {
    label: "cafés in each of Kitchener's neighbourhoods, as bubbles",
    caption: "Each neighbourhood a dot at its `centroid()`, its `size` by how many cafés: the square root, so a dot's area grows with the count.",
    shows: "map",
    sql: `select n.name, count(c.osm) as cafes, centroid(n.shape) as shape,
  4 + 3 * sqrt(count(c.osm)) as size, count(c.osm) as label
from pois n
join pois c on c.tags ->> 'amenity' = 'cafe' and within(c.geom, n.shape)
where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=10')
  and within(n.geom, 'Kitchener') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
group by n.osm order by cafes desc`,
  },
  {
    label: "Kitchener's bus routes, in their own colours",
    caption: "Each route's `color` is its OSM `colour` tag; `size` draws the light rail thicker.",
    shows: "map",
    sql: `select json_extract(tags, '$.name') as name, json_extract(tags, '$.colour') as color,
  case when tags ->> 'route' = 'light_rail' then 5 else 2 end as size, shape
from pois
where tags ->> 'route' in ('bus', 'light_rail') and intersects(shape, 'Kitchener')
  and tags ->> 'network' in ('Grand River Transit', 'Ion')
order by size`,
  },
  {
    label: "Kitchener's neighbourhoods, by cafés per square kilometre",
    caption: "A choropleth of a rate: each area's cafés over its `area()` in km². Big areas with a few cafés fall back.",
    shows: "map",
    sql: `with n as (
  select n.osm, n.name, count(c.osm) as cafes, area(n.shape) / 1e6 as km2, n.shape
  from pois n
  left join pois c on c.tags ->> 'amenity' = 'cafe' and within(c.geom, n.shape)
  where n.tags ->> 'boundary' = 'administrative' and has_tag(n.tags, 'admin_level=10')
    and within(n.geom, 'Kitchener') and json_extract(n.shape, '$.type') in ('Polygon', 'MultiPolygon')
  group by n.osm
)
select name, cafes, round(km2, 1) as km2, round(cafes / km2, 1) as per_km2, shape,
  case when cafes = 0 then '#f3f4f6' when cafes / km2 < 1 then '#fcd34d'
    when cafes / km2 < 3 then '#f59e0b' else '#b45309' end as color,
  0.7 as opacity, case when cafes > 0 then round(cafes / km2, 1) end as label
from n order by per_km2 desc`,
  },
  {
    label: "Kitchener's libraries, 1 km around each, and the schools inside",
    caption: "`outline(around(geom, 1000))` draws the circle that `within()` reads.",
    shows: "map",
    sql: `with layer_libraries as (
  select name, geom, 10 as size from pois where tags ->> 'amenity' = 'library' and within(geom, 'Kitchener')
), layer_1_km_around as (
  select name, outline(around(geom, 1000)) as shape from layer_libraries
)
select distinct 'schools' as layer, s.name, s.geom
from layer_libraries l, pois s
where s.tags ->> 'amenity' = 'school' and within(s.geom, around(l.geom, 1000))`,
  },
  {
    label: "Waterloo homes, coloured by how far they are from a bus stop",
    caption: "Each home's `layer` is its band of distance to its `nearest()` stop, and `color` gives each band its colour. The farthest are drawn last, on top. A home with no stop found nearby has no distance: it's in the last band.",
    shows: "map",
    budget: 20,
    sql: `select json_extract(h.tags, '$.addr:housenumber') || ' ' || json_extract(h.tags, '$.addr:street') as address,
  round(n.distance) as metres, h.geom as shape,
  case when n.distance < 200 then 'under 200 m' when n.distance < 400 then '200–400 m'
    when n.distance < 800 then '400–800 m' else '800 m or more' end as layer,
  case when n.distance < 200 then '#1d4ed8' when n.distance < 400 then '#60a5fa'
    when n.distance < 800 then '#fbbf24' else '#dc2626' end as color,
  3 as size
from pois h left join nearest('highway=bus_stop', h.geom) n
where h.tags ->> 'addr:housenumber' is not null and within(h.geom, 'Waterloo, Ontario')
order by n.distance is null, n.distance`,
  },
  {
    label: "every tag of each thing named Kitchener City Hall",
    sql: `select p.osm, t.key || '=' || t.value as tag
from pois p, json_each(p.tags) t
where p.name = 'Kitchener City Hall' and within(p.geom, 'Kitchener')`,
  },
  {
    label: "Kitchener in a grid: which spots have a supermarket, a pharmacy and a school within 800 m",
    caption: "A 15-minute neighbourhood map: a 400 m grid (`with recursive`), and each cell's `nearest()` of each kind. Green has all three within a walk; red, none. It takes ten seconds or so.",
    shows: "map",
    budget: 20,
    sql: `with recursive
  -- The place, the grid's cell and the walk, in metres.
  p(place, metres, walk) as (select 'Kitchener', 400, 800),
  box as (
    select min(value ->> '$[0]') as w, min(value ->> '$[1]') as s, max(value ->> '$[0]') as e, max(value ->> '$[1]') as n,
      metres / 111320.0 as dy, metres / 111320.0 / cos(radians(avg(value ->> '$[1]'))) as dx, place, walk
    from p, json_tree(outline(p.place))
    where type = 'array' and json_type(value, '$[0]') in ('real', 'integer')
  ),
  xs(x) as (select w from box union all select x + dx from xs, box where x < e),
  ys(y) as (select s from box union all select y + dy from ys, box where y < n),
  grid as materialized (
    select x, y, dx, dy, walk, json_object('type', 'Point', 'coordinates', json_array(x, y)) as geom
    from xs, ys, box
    where within(json_object('type', 'Point', 'coordinates', json_array(x, y)), place)
  ),
  near as (
    select x, y, dx, dy,
      coalesce(a.distance < walk, 0) + coalesce(b.distance < walk, 0) + coalesce(c.distance < walk, 0) as has
    from grid g
    left join nearest('shop=supermarket', g.geom) a
    left join nearest('amenity=pharmacy', g.geom) b
    left join nearest('amenity=school', g.geom) c
  )
select has as of_3,
  json_object('type', 'Polygon', 'coordinates', json_array(json_array(
    json_array(x - dx / 2, y - dy / 2), json_array(x + dx / 2, y - dy / 2), json_array(x + dx / 2, y + dy / 2),
    json_array(x - dx / 2, y + dy / 2), json_array(x - dx / 2, y - dy / 2)))) as shape,
  case has when 3 then 'all three' when 2 then 'two' when 1 then 'one' else 'none' end as layer,
  case has when 3 then '#15803d' when 2 then '#86efac' when 1 then '#fbbf24' else '#dc2626' end as color,
  0.5 as opacity
from near`,
  },
  {
    label: "Kitchener's busiest bus corridors",
    caption: "Each street drawn by how many bus routes run along it. `as materialized` reads each side once: a plain join of `pois` to `pois` here reads the streets again for every route's every member, and takes minutes.",
    shows: "map",
    sql: `with top as materialized (
  select m.value ->> 'osm' as osm, count(distinct r.osm) as routes
  from pois r, json_each(r.members) m
  where r.tags ->> 'route' = 'bus' and within(r.geom, 'Kitchener') and m.value ->> 'osm' like 'w%'
  group by 1),
streets as materialized (
  select osm, name, shape from pois
  where tags ->> 'highway' is not null and within(geom, 'Kitchener'))
select s.name, t.routes, s.shape, 1 + t.routes / 2.0 as size,
  case when t.routes >= 8 then '#b91c1c' when t.routes >= 4 then '#f97316' else '#fbbf24' end as color
from top t join streets s using (osm)
order by t.routes`,
  },
  {
    label: "how recent the data is",
    sql: `select date(osm_timestamp) as day, osm_revision, build
from meta`,
  },
];

// An example's picture (tools/sqlthumbs.mjs makes them): one that shows a map or a chart
// has one, by its label's slug ("Kitchener's parks, on the map": kitcheners-parks-on-the-map).
export const slugOf = (label) => label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70).replace(/-$/, "");
export const thumbOf = (e) => (e.shows ? `/img/sql/ex/${slugOf(e.label)}.jpg` : null);
