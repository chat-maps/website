-- Queries of the live planet, for compare.mjs live: big places, tags anywhere, tags that aren't kinds.

select osm, name, geom, area(shape), tags from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Ontario')

-- differs: no size_m2 (#1208)
-- differs: edited and version not in select * (#1376)
select * from pois where tags ->> 'amenity' = 'embassy' and within(geom, 'Canada')

select osm, name, shape from pois where tags ->> 'aeroway' = 'aerodrome' and within(geom, 'Ontario')

select count(*), sum(area(shape)) from pois where tags ->> 'leisure' = 'golf_course' and within(geom, 'Ohio')

select osm, name, geom from pois where tags ->> 'tourism' in ('museum', 'gallery') and within(geom, 'Switzerland')

select osm, name, popularity from pois where tags ->> 'tourism' = 'zoo' and tags ->> 'name' is not null and within(geom, 'Germany') order by popularity desc, osm

select osm, name from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'cuisine' = 'ice_cream' and within(geom, 'Denmark')

select osm, name, geom, area(shape) from pois where tags ->> 'natural' = 'peak' and lat between 45 and 48 and lon between 5 and 11

select osm, name from pois where tags ->> 'railway' = 'station' and within(geom, 'Ontario')

select osm, shape from pois where tags ->> 'route' = 'ferry' and within(geom, 'British Columbia')

select osm, name, geom, tags from pois where tags ->> 'leisure' = 'ice_rink' and within(geom, 'Quebec')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'New York')

select osm, name, geom, tags from pois where tags ->> 'vending' = 'cheese'

select osm from pois where has_tag(tags, 'vending~cheese')

select osm, name, geom, area(shape) from pois where tags ->> 'brand:wikidata' = 'Q175106' and within(geom, 'Alberta')

select osm, name, geom from pois where tags ->> 'brand' = 'Tim Hortons' and within(geom, 'Quebec')

select osm, name, shape from pois where tags ->> 'aerialway' = 'zip_line' and tags ->> 'name' = 'Zip Line'

select osm, name from pois where tags ->> 'wikidata' = 'Q243'

select osm, name, geom from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'brand' = 'Second Cup'

-- A key nothing has: no rows
select osm, name from pois where tags ->> 'no_such_key' = 'x'

select osm, name from pois where tags ->> 'diplomatic' = 'consulate' and within(geom, 'Ontario')

select osm, name, tags from pois where tags ->> 'man_made' = 'telescope' and tags ->> 'telescope:type' = 'radio'

select osm, name from pois where tags ->> 'diplomatic' = 'consulate' and within(geom, 'Ontario')

select osm, name, tags from pois where tags ->> 'diplomatic' = 'embassy' and within(geom, 'Canada')

select osm, name, geom from pois where tags ->> 'site' = 'piste' and within(geom, 'British Columbia')

select osm, name, geom from pois where tags ->> 'surface' = 'cobblestone' and within(geom, 'Nova Scotia')

select osm from pois where tags ->> 'roof:shape' = 'onion' and within(geom, 'Belgium')

select osm, name, tags from pois where tags ->> 'heritage' = '1' and within(geom, 'Denmark')

select osm, name, tags from pois where tags ->> 'fountain' is not null and within(geom, 'Switzerland')

select osm, name, area(shape) from pois where tags ->> 'wetland' = 'bog' and within(geom, 'Wales')

-- (Places whose shapes are read where they reach, #719.)
select osm, name from pois where tags ->> 'route' = 'bus' and intersects(shape, 'Guelph')

select osm, name from pois where tags ->> 'boundary' = 'administrative' and intersects(shape, 'Guelph')

select osm, name, geom from pois where tags ->> 'waterway' = 'river' and intersects(shape, 'Hamilton, Ontario')

select osm, name from pois where tags ->> 'leisure' = 'park' and intersects(shape, 'Toronto')

select osm, name from pois where tags ->> 'route' = 'train' and intersects(shape, 'Ontario')

select osm, name from pois where tags ->> 'boundary' = 'national_park' and intersects(shape, 'Alberta')

select osm, name, area(shape) from pois where tags ->> 'natural' = 'water' and tags ->> 'name' is not null and intersects(shape, 'Muskoka')

select b.osm, count(*) from pois b, pois a where b.tags ->> 'aeroway' = 'aerodrome' and within(b.geom, 'Toronto') and a.tags ->> 'aeroway' = 'runway' and within(a.geom, b.shape) group by 1

select osm, line_length(shape) from pois where tags ->> 'route' = 'ferry' and intersects(shape, 'Vancouver')

select sum(line_length(shape)), sum(road_length(shape)), count(*) from pois where tags ->> 'highway' = 'motorway' and within(geom, 'Toronto')

select area(outline('Ontario')), centroid(outline('Ontario')), area(hull(outline('Canada')))

-- pois by name, addresses and crossings.
select osm, name, lon, lat from pois where name = 'Tim Hortons' and within(geom, 'Toronto') order by osm

select count(*) from pois where name = 'Tim Hortons' and within(geom, 'Canada')

-- differs: any_name and match, new (#1331)
select name, any_name, osm from pois where any_name match 'moma' order by osm

select name, osm, popularity from pois where name like 'eiffel tower%' order by popularity desc, osm

-- differs: match, new (#1331)
select name, osm from pois where name match 'public library' and within(geom, 'Ohio') order by osm

select name, osm from pois where name = '東京タワー' or name = 'Σταθμός Λαρίσης' or name like 'münchen haupt%' order by osm

-- differs: address, new (address match)
select osm, address from pois where address match '10 downing st' and within(geom, 'London') order by osm

-- differs: address, new (address match)
select address, osm, osm_summary(tags) from pois where address match '221b baker' and within(geom, 'London') order by osm

-- differs: address, new (address match)
select address, osm from pois where address match 'queen st w toronto' order by osm

-- differs: address, new (address match)
select count(*) from pois where address match 'guelph'

-- differs: address, new (address match)
select address from pois where address match '1600 pennsylvania ave' and within(geom, 'Washington, District of Columbia')

-- differs: address, new (address match)
select count(*) from pois where address match '10 ontario'

select * from crossings where a like 'king%' and b like 'weber%' and within(geom, 'Waterloo, Ontario')

select a, b, town, region from crossings where a = 'King Street West' and within(geom, 'Toronto')

select a, b, geom from crossings where b like 'yonge%' and within(geom, 'Toronto')

select a, b, town, country from crossings where a = 'Hollywood Boulevard' and b = 'Vine Street'

select a, b from crossings where (a like 'queen%' or b like 'queen%') and within(geom, 'Guelph') order by a, b

select a from crossings

select name, osm from pois where name = 'Main Street' and within(geom, 'Vermont') order by osm limit 5

select name from pois where name like 'springfield%' and tags ->> 'place' = 'city' order by name, osm

-- differs: match, new (#1331)
select p.name, p.osm from pois p where p.name match 'library' and p.tags ->> 'amenity' = 'library' and within(p.geom, 'Guelph') order by p.osm

-- (The most first, and any few: read till there are enough.)
select area(shape) from pois where tags ->> 'natural' = 'water' and within(geom, 'Canada') order by area(shape) desc limit 10

select popularity from pois where tags ->> 'tourism' = 'museum' and within(geom, 'France') order by popularity desc limit 10

select area(shape) from pois where tags ->> 'leisure' in ('park', 'nature_reserve') and within(geom, 'Ontario') and length(name) > 0 order by area(shape) desc limit 20

select count(*) from (select osm from pois where within(geom, 'England') limit 10)

select count(distinct osm) from (select osm from pois where has_tag(tags, 'cuisine=ramen') limit 50)

-- (By the rarer of two tags.)
select osm from pois where tags ->> 'route' = 'bus' and has_tag(tags, 'network=TCL') and within(geom, 'France')

select a.name, (select max(area(p.shape)) from pois p where p.tags ->> 'leisure' = 'park' and within(p.geom, a.shape)) as biggest from pois a where a.tags ->> 'boundary' = 'administrative' and has_tag(a.tags, 'admin_level=10') and within(a.geom, 'Kitchener')

select osm from pois where tags ->> 'amenity' = 'cafe' and exists (select 1 from pois s where s.tags ->> 'highway' = 'bus_stop' and within(s.geom, around(pois.geom, 100))) and within(geom, 'Kitchener')

with river as (select shape from pois where osm = 'r6885946') select d.osm, d.name, d.geom from pois d, river r where d.tags ->> 'waterway' in ('dam', 'weir') and dwithin(d.geom, r.shape, 100)

select osm, name from pois where tags ->> 'man_made' in ('lighthouse', 'windmill', 'watermill') and within(geom, 'Denmark')

select osm from pois where tags ->> 'natural' in ('geyser', 'fumarole', 'hot_spring')

select osm, name, popularity from pois where tags ->> 'tourism' in ('museum', 'zoo', 'aquarium') and within(geom, 'Ontario') order by popularity desc limit 40

select osm from pois where (tags ->> 'amenity' = 'cafe' or tags ->> 'shop' = 'bakery') and within(geom, 'Toronto')

-- A key of any value, by shape: what reaches a small place, by its tiles or by the copy.
select osm, name from pois where tags ->> 'amenity' is not null and intersects(shape, around('{"type":"Point","coordinates":[-80.4965,43.4445]}', 300)) order by osm

select osm, tags from pois where tags ->> 'shop' is not null and tags ->> 'name' is not null and intersects(shape, around('{"type":"Point","coordinates":[2.35,48.857]}', 300)) order by osm

-- All there is in a place too big to hold: gone through some tiles at a time (scan.rs).
select tags ->> 'building' as b, count(*) as n, count(name) as named, max(edited) as last, sum(version) as versions
from pois where within(geom, 'Paris') group by 1 order by n desc, b limit 40

select osm, name, round(area(shape)) as m2, lon, lat from pois
where within(geom, 'Paris') and length(name) > 80 order by osm
