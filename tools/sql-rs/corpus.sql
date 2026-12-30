-- Queries that both engines must answer alike (compare.mjs), over a cut of Kitchener.
-- One each paragraph. Without an order by, rows are compared as a set.

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'natural' = 'water' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'highway' = 'primary' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'route' = 'bus' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'boundary' is not null and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'type' = 'multipolygon' and within(geom, 'Kitchener')

-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'type' = 'restriction' and within(geom, 'Kitchener')

select osm, name, area(shape), popularity, lon, lat, geom from pois where tags ->> 'building' = 'yes' and within(geom, 'Kitchener')

select osm, tags, area(shape), geom from pois where tags ->> 'building' is not null and within(geom, 'Waterloo')

select osm, shape, parents from pois where tags ->> 'highway' is not null and within(geom, 'Kitchener')

select osm, tags, geom, area(shape) from pois where tags ->> 'highway' in ('footway', 'cycleway', 'path') and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'shop' is not null and within(geom, 'Kitchener')

select osm, name from pois where (tags ->> 'amenity' = 'cafe' or tags ->> 'shop' = 'coffee') and within(geom, 'Kitchener')

select osm, name from pois where (tags ->> 'amenity' = 'restaurant' or tags ->> 'cuisine' is not null) and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' in ('bar', 'pub') and (within(geom, 'Kitchener') or within(geom, 'Waterloo'))

select tags ->> 'amenity' kind, count(*) n, avg(area(shape)) from pois where tags ->> 'amenity' is not null and within(geom, 'Kitchener') group by 1 order by 2 desc, 1

select name, count(*) n from pois where tags ->> 'amenity' = 'fast_food' and within(geom, 'Kitchener') group by name having n > 1 order by n desc, name

select osm, name, area(shape) from pois where tags ->> 'leisure' = 'park' and within(geom, 'Kitchener') order by area(shape) desc, osm limit 20

select osm, name, popularity from pois where tags ->> 'amenity' = 'school' and within(geom, 'Kitchener') order by popularity desc, osm limit 20

select osm, name from pois where tags ->> 'amenity' = 'place_of_worship' and tags ->> 'religion' = 'christian' and within(geom, 'Kitchener')

select osm, name from pois where has_tag(tags, 'cuisine~pizza') and within(geom, 'Kitchener')

select osm, name from pois where has_tag(tags, 'amenity') and has_tag(tags, 'name') and within(geom, 'Kitchener')

select osm, name, tags from pois where tags ->> 'brand' = 'Tim Hortons' and within(geom, 'Kitchener')

select osm, tags from pois where tags ->> 'addr:street' = 'King Street East' and within(geom, 'Kitchener')

select osm, tags from pois where json_extract(tags, '$.shop') = 'car_repair' and within(geom, 'Kitchener')

select osm, name from pois where 'cafe' = tags ->> 'amenity' and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'amenity' = 'bar' and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and lon between -80.50 and -80.48 and lat between 43.44 and 43.46

select osm, tags, geom, area(shape), shape from pois where lon > -80.495 and lon < -80.490 and lat > 43.450 and lat < 43.454

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener') and lat > 43.45

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'r2062153')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'kitchener, ontario')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'waterloo on')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Cambridge')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'the Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and name like 'tim%' and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and name is null and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and name = 'Starbucks' and within(geom, 'Kitchener')

select count(*) from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'wheelchair' = 'yes' and within(geom, 'Kitchener')

select count(*), count(distinct osm), sum(area(shape)), min(lon), max(lat) from pois where tags ->> 'landuse' is not null and within(geom, 'Kitchener')

select a.osm, b.osm from pois a join pois b on a.name = b.name and a.osm < b.osm where a.tags ->> 'amenity' = 'cafe' and b.tags ->> 'amenity' = 'cafe' and within(a.geom, 'Kitchener') and within(b.geom, 'Kitchener')

select a.osm, (select count(*) from pois b where b.tags ->> 'highway' = 'bus_stop' and b.lon between a.lon - 0.002 and a.lon + 0.002 and b.lat between a.lat - 0.002 and a.lat + 0.002) stops from pois a where a.tags ->> 'amenity' = 'school' and within(a.geom, 'Kitchener')

with c as (select * from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener')) select name, tags ->> 'opening_hours' h from c where h is not null

select m.value ->> 'role' role, count(*) from pois, json_each(members) m where tags ->> 'type' = 'restriction' and within(geom, 'Kitchener') group by 1 order by 1

select osm_id('Kitchener'), osm_id('kitchener, ontario'), osm_id('Waterloo'), osm_id('w12'), osm_id('no such place at all')

select osm, name from pois where not (tags ->> 'amenity' = 'cafe') and tags ->> 'cuisine' = 'coffee_shop' and within(geom, 'Kitchener')

select osm, case when tags ->> 'takeaway' = 'yes' then 1 else 0 end t from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitchener')

select osm from pois where tags ->> 'amenity' = 'it''s' and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Nowhere Such Place')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Kitch')

select nope from pois where tags ->> 'amenity' = 'cafe'

select osm, tag_is(tags, 'amenity=cafe') a, has_tag(tags, 'amenity=cafe') b, tag_is(tags, 'amenity') c, has_tag(tags, 'cuisine~pizza') d from pois where tags ->> 'cuisine' is not null and within(geom, 'Kitchener')

select osm from pois where tags ->> 'cuisine' = 'coffee_shop' and (tags ->> 'amenity' = 'cafe') is not true and within(geom, 'Kitchener')

select osm, name, area(shape), shape from pois where tags ->> 'leisure' is not null and within(geom, 'Waterloo')

select osm, name, area(shape), geom from pois where tags ->> 'landuse' is not null and within(geom, 'Waterloo')

select osm, geom, area(shape), tags from pois where tags ->> 'waterway' is not null and within(geom, 'Kitchener')

select osm, shape from pois where tags ->> 'waterway' is not null and within(geom, 'Kitchener')

select osm, geom, area(shape) from pois where tags ->> 'boundary' = 'administrative' and lon between -81 and -80 and lat between 43 and 44

select osm, shape from pois where tags ->> 'boundary' = 'administrative' and lon between -81 and -80 and lat between 43 and 44

-- differs: a cut's routes and boundaries whose points are all outside it, no longer missed (#1204)
select osm, geom, area(shape), tags from pois where tags ->> 'type' is not null and lon between -81 and -80 and lat between 43 and 44

select a.osm, b.osm from pois a join pois b on b.tags ->> 'amenity' = 'bench' and within(b.geom, a.osm) where a.tags ->> 'leisure' = 'park' and within(a.geom, 'Kitchener')

select p.osm, c.osm from pois p left join pois c on c.tags ->> 'amenity' = p.tags ->> 'amenity' and c.osm <> p.osm and within(c.geom, 'Kitchener') where p.tags ->> 'amenity' = 'library' and within(p.geom, 'Kitchener')

select osm, shape, area(shape) from pois where tags ->> 'boundary' is not null and within(geom, 'Waterloo')

-- differs: a cut's routes and boundaries whose points are all outside it, no longer missed (#1204)
select osm, geom, area(shape) from pois where tags ->> 'type' = 'route' and lon < -80.4

select osm, geom, area(shape), shape from pois where tags ->> 'natural' is not null and lat > 43

-- (A join by id, in a place.)
select a.osm, b.osm from pois a, pois b where a.tags ->> 'highway' = 'bus_stop' and within(a.geom, 'Canada') and b.tags ->> 'highway' = 'bus_stop' and within(b.geom, 'Canada') and b.osm = a.osm

-- differs: a cut's routes and boundaries whose points are all outside it, no longer missed (#1204)
select r.osm, m.value ->> 'osm', s.name from pois r, json_each(r.members) m, pois s where r.tags ->> 'type' is not null and within(r.geom, 'Canada') and s.tags ->> 'highway' is not null and within(s.geom, 'Canada') and s.osm = m.value ->> 'osm'

select osm, name from pois where osm in ('n1', 'x', 'w0', 'n01', 'r5', '') and tags ->> 'highway' is not null and within(geom, 'Canada')

-- (By a name, of the rows kept: a join's and an exists'.)
select a.osm, s.osm from pois a, pois s where a.tags ->> 'addr:street' is not null and within(a.geom, 'Canada') and s.tags ->> 'highway' is not null and within(s.geom, 'Canada') and s.name = a.tags ->> 'addr:street'

select a.osm from pois a where a.tags ->> 'addr:street' is not null and within(a.geom, 'Canada') and not exists (select 1 from pois s where s.tags ->> 'highway' is not null and intersects(s.shape, 'Canada') and s.name = a.tags ->> 'addr:street')

select osm, name from pois where name in ('King Street East', 'Tim Hortons', '') and tags ->> 'highway' is not null and within(geom, 'Canada')

select a.osm, b.osm from pois a, pois b where a.tags ->> 'amenity' is not null and within(a.geom, 'Canada') and b.tags ->> 'amenity' is not null and within(b.geom, 'Canada') and b.name = a.tags ->> 'capacity'

-- differs: a cut's routes and boundaries whose points are all outside it, no longer missed (#1204)
select osm, name from pois

-- differs: a new table, of the data itself (#1233)
select * from meta

select osm, name, shape from pois where tags ->> 'waterway' in ('dam', 'weir', 'river') and within(geom, 'Kitchener')

select osm, name from pois where tags ->> 'amenity' in ('cafe', 'school', 'nothing_at_all', 'parking', 'bench', 'library') and within(geom, 'Waterloo')

select osm, name from pois where (tags ->> 'amenity' = 'cafe' or tags ->> 'building' = 'school' or tags ->> 'brand' = 'Tim Hortons') and within(geom, 'Kitchener')

select osm from pois where tags ->> 'boundary' in ('administrative', 'protected_area') and intersects(shape, 'Kitchener')

select osm, name, popularity from pois where tags ->> 'amenity' in ('school', 'library', 'cafe') and within(geom, 'Kitchener') order by popularity desc, osm limit 30

select a.osm, b.osm from pois a join pois b on dwithin(a.geom, b.geom, 200) where a.tags ->> 'amenity' = 'library' and within(a.geom, 'Kitchener') and b.tags ->> 'amenity' in ('cafe', 'bench', 'parking')
