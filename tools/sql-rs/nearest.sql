-- nearest, through both engines: node tools/sql-rs/compare.mjs OTHER CUT|live nearest.sql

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
