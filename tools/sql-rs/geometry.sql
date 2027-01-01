-- The geometry functions (compare.mjs), on a cut of Kitchener or live.
select osm, line_length(shape) m from pois where tags ->> 'highway' = 'primary' and within(geom, 'Kitchener')

select sum(line_length(shape)), count(*) from pois where tags ->> 'highway' = 'secondary' and within(geom, 'Kitchener')

select osm, area(shape), centroid(shape), hull(shape) from pois where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener')

select osm, area(hull(shape)) / area(shape) k from pois where tags ->> 'building' = 'retail' and within(geom, 'Kitchener')

select hull(collect(geom)), centroid(collect(geom)), collect(geom) from (select geom from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener') order by osm)

select k, collect(shape) from (select tags ->> 'leisure' k, shape from pois where tags ->> 'leisure' in ('park', 'track', 'pitch') and within(geom, 'Kitchener') order by k, osm) group by k order by k

select collect(shape) from (select shape from pois where tags ->> 'amenity' = 'fire_station' and within(geom, 'Kitchener') order by osm)

-- differs: distances in whole metres
select a.osm a, b.osm b, distance(a.geom, b.geom) d from pois a, pois b where a.tags ->> 'amenity' = 'library' and within(a.geom, 'Kitchener') and b.tags ->> 'amenity' = 'cafe' and within(b.geom, 'Kitchener') and dwithin(a.geom, b.geom, 800)

-- differs: distances in whole metres
select a.osm a, b.osm b, distance(a.shape, b.shape) d from pois a, pois b where a.tags ->> 'amenity' = 'library' and within(a.geom, 'Kitchener') and b.tags ->> 'leisure' = 'park' and within(b.geom, 'Kitchener')

select a.osm a, b.osm b from pois a, pois b where a.tags ->> 'amenity' = 'school' and within(a.geom, 'Kitchener') and b.tags ->> 'leisure' = 'playground' and within(b.geom, 'Kitchener') and dwithin(a.shape, b.shape, 100)

select a.osm a, b.osm b from pois a, pois b where a.tags ->> 'amenity' = 'library' and within(a.geom, 'Kitchener') and b.tags ->> 'amenity' = 'cafe' and within(b.geom, around(a.geom, 500))

select around(geom, 250), outline(around(geom, 250)), area(outline(around(geom, 250))) from pois where tags ->> 'amenity' = 'library' and within(geom, 'Kitchener')

select p.osm, count(*) n from pois p, pois b where p.tags ->> 'leisure' = 'park' and within(p.geom, 'Kitchener') and b.tags ->> 'leisure' = 'playground' and within(b.geom, p.shape) group by 1

select osm, name from pois where tags ->> 'leisure' = 'park' and intersects(shape, 'Kitchener')

select osm, name from pois where tags ->> 'route' = 'bus' and intersects(shape, 'Kitchener')

select osm, name, shape from pois where tags ->> 'highway' = 'motorway' and intersects(shape, 'Kitchener')

select osm from pois where tags ->> 'highway' = 'residential' and intersects(shape, around('{"type":"Point","coordinates":[-80.49,43.45]}', 600))

select r.osm, r.name from pois p, pois r where p.name = 'Victoria Park' and p.tags ->> 'leisure' = 'park' and within(p.geom, 'Kitchener') and r.tags ->> 'highway' = 'residential' and intersects(r.shape, p.shape)

select w.osm, count(*) n from pois w, pois r where w.tags ->> 'waterway' = 'river' and within(w.geom, 'Kitchener') and r.tags ->> 'highway' = 'footway' and intersects(r.shape, w.shape) group by 1

select a.osm, b.osm from pois a, pois b where a.tags ->> 'railway' = 'rail' and within(a.geom, 'Kitchener') and b.tags ->> 'highway' = 'primary' and within(b.geom, 'Kitchener') and intersects(a.shape, b.shape) = 1

select outline('Kitchener'), area(outline('Kitchener'))

select osm, osm_summary(tags) from pois where within(geom, around('{"type":"Point","coordinates":[-80.49,43.45]}', 300))

select area(null), centroid(null), hull('no'), line_length('{"type":"x"}'), distance(null, null), around(null, 5), outline(null), intersects(null, 'Kitchener'), area('{"type":"Point","coordinates":[1,2]}')

select json_extract(shape, '$.type') t, count(*) from pois where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener') group by 1

select hull('{"type":"LineString","coordinates":[[0,0],[1,1],[2,2]]}'), hull('{"type":"MultiPoint","coordinates":[[3,4],[3,4]]}'), centroid('{"type":"LineString","coordinates":[[1,2],[1,2]]}'), centroid('{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1.23456789,2]},{"type":"Point","coordinates":[3,4]}]}')

select osm, name from pois where tags ->> 'highway' = 'primary' and within(geom, 'Waterloo, Ontario') and intersects(shape, 'Kitchener')

-- differs: simplify() is new (#1156)
select osm, simplify(shape, 5), simplify(shape, 50), simplify(p.shape, 400), area(simplify(shape, 20)) from pois p where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener')

-- differs: simplify() is new (#1156)
select osm, simplify(shape, 300) from pois where tags ->> 'waterway' = 'river' and intersects(shape, 'Kitchener')

select osm, name, round(area(shape) / 1e4) from pois where tags ->> 'natural' = 'water' and within(geom, 'Kitchener') order by area(shape) desc limit 12

select p.osm, area(p.shape) a from pois p where p.tags ->> 'leisure' = 'park' and within(p.geom, 'Kitchener') and area(p.shape) > 50000 order by a desc limit 8

select tags ->> 'landuse' l, count(area(shape)), round(sum(area(shape)) / 1e4) from pois where tags ->> 'landuse' is not null and within(geom, 'Kitchener') group by l order by l

-- what's near a shape, not only in its box (Reach): a join's points, and shapes
select b.osm from pois a, pois b where a.tags ->> 'highway' = 'secondary' and within(a.geom, 'Kitchener') and b.tags ->> 'amenity' = 'cafe' and within(b.geom, 'Kitchener') and dwithin(b.geom, a.shape, 60)

select b.osm from pois a, pois b where a.tags ->> 'leisure' = 'park' and within(a.geom, 'Kitchener') and b.tags ->> 'highway' = 'footway' and intersects(b.shape, around(a.shape, 15)) and within(b.geom, 'Kitchener') limit 5000
