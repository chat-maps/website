-- junctions and nearest, through both engines: node tools/sql-rs/compare.mjs OTHER CUT|live junctions.sql

select * from junctions where tags ->> 'highway' = 'residential' and within(geom, 'Waterloo, Ontario')

select count(*), count(distinct node), sum(bearing), sum(is_end), sum(forward) from junctions where has_tag(tags, 'highway') and within(geom, 'Kitchener')

select node, count(*) n from junctions where tags ->> 'highway' in ('primary', 'secondary', 'tertiary') and within(geom, 'Waterloo, Ontario') group by node having n >= 4 order by n desc, node

select node, way, name, bearing from junctions where within(geom, around('{"type":"Point","coordinates":[-80.52,43.46]}', 200))

select way, node, is_end, bearing from junctions where tags ->> 'railway' = 'rail' and lon between -80.55 and -80.45 and lat between 43.44 and 43.48

select r.way, s.way, s.name from junctions r join junctions s on s.node = r.node where r.tags ->> 'railway' = 'rail' and within(r.geom, 'Waterloo, Ontario') and has_tag(s.tags, 'highway') and within(s.geom, 'Waterloo, Ontario') and r.forward = 1 and s.forward = 1

select count(*) from junctions where (tags ->> 'highway' = 'footway' or tags ->> 'railway' = 'platform') and within(geom, 'Waterloo, Ontario')

select count(*) from junctions where tags ->> 'highway' = 'residential' and (within(geom, 'Kitchener') or within(geom, 'Waterloo, Ontario'))

-- differs: a tag's enough, with no box (#1172)
select * from junctions where tags ->> 'highway' = 'residential'

select name, osm, distance from nearest('amenity=cafe', '{"type":"Point","coordinates":[-80.52,43.46]}', 5)

-- differs: pois' new edited and version columns (#1171)
select * from nearest('amenity=library', '{"type":"Point","coordinates":[-80.52,43.46]}', 1, 5000)

select name, osm, distance from nearest('shop=%', '{"type":"Point","coordinates":[-80.52,43.465]}', 12, 1500) order by distance

select osm, distance from nearest('shop=c%', '{"type":"Point","coordinates":[-80.52,43.465]}', 12, 1500)

select name, distance from nearest('amenity=no_such', '{"type":"Point","coordinates":[-80.52,43.46]}', 3)

select h.name, n.osm, n.distance from pois h, nearest('highway=bus_stop', h.geom) n where h.tags ->> 'amenity' = 'school' and within(h.geom, 'Waterloo, Ontario')

select h.osm, count(*), max(n.distance) from pois h, nearest('amenity=restaurant', h.geom, 3, 800) n where h.tags ->> 'tourism' = 'hotel' and within(h.geom, 'Kitchener') group by 1

select * from nearest('cafe', '{"type":"Point","coordinates":[-80.52,43.46]}')

select * from nearest('amenity=cafe', null)

select name from nearest('amenity=cafe', '{"type":"Point","coordinates":[-80.52,43.46]}', -1)

-- (A join by node, each side's tags an in.)
select r.node, r.way, t.way from junctions r join junctions t using (node) where r.tags ->> 'highway' in ('primary', 'secondary', 'tertiary', 'residential') and within(r.geom, 'Canada') and t.tags ->> 'highway' in ('cycleway', 'path', 'footway') and within(t.geom, 'Canada')

-- (No tag: any way's, a building's or a park's too, but no nodes' or relations' parts of tiles read, #1273.)
select * from junctions where lon between -80.55 and -80.5 and lat between 43.45 and 43.48

select * from junctions where within(geom, around('{"type":"Point","coordinates":[-80.52,43.46]}', 0))

select count(*) from junctions where tags ->> 'highway' is null and within(geom, 'Waterloo, Ontario')

-- (And what it read, no crossings' nodes, isn't taken by nearest for all there is with the tag.)
with j as materialized (select (select count(*) from junctions where tags ->> 'highway' = 'crossing' and lon between -80.525 and -80.52 and lat between 43.46 and 43.465) + (select count(*) from junctions where tags ->> 'highway' = 'crossing' and lon between -80.526 and -80.52 and lat between 43.459 and 43.466) n) select j.n, x.osm, x.distance from j, nearest('highway=crossing', '{"type":"Point","coordinates":[-80.523,43.4625]}', 3 + 0 * j.n, 300) x

select a.node, count(*) from junctions a, junctions b, pois p where a.way = 'w4004742' and b.node = a.node and p.osm = a.node and a.lon between -80.55 and -80.5 and a.lat between 43.45 and 43.48 and b.lon between -80.55 and -80.5 and b.lat between 43.45 and 43.48 and p.lon between -80.55 and -80.5 and p.lat between 43.45 and 43.48 group by 1
