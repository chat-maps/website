-- pois by name, addresses and crossings, through both engines: node tools/sql-rs/compare.mjs OTHER CUT names.sql

select osm, name, lon, lat from pois where name = 'King Street North' order by osm

select osm, name from pois where name like 'king st%' and within(geom, 'Waterloo, Ontario') order by osm

-- differs: match and any_name, new (#1331)
select name, any_name, osm from pois where any_name match 'tim hort*' and within(geom, 'Kitchener') order by osm

-- differs: match, new (#1331)
select name, osm, popularity from pois where name match 'public library' and lon between -81 and -80 and lat between 43 and 44 order by osm

select name, osm from pois where name like 'conestoga%' and tags ->> 'amenity' = 'college' order by name, osm

select count(*), count(distinct osm) from pois where name like 'w%' and within(geom, 'Kitchener')

-- differs: any_name and match, new (#1331)
select name, osm from pois where any_name match 'uw' or name = 'University of Waterloo' order by osm

select name, osm, lon from pois where name like 'ixpress%' or name = 'iXpress University to Conestoga Station' order by osm

-- differs: match, new (#1331)
select name, osm from pois where name match 'tim hort*' or name like 'tim%' order by osm

select name, osm from pois where name = 'Café Pyrus' or name like 'cafe p%' order by osm

select name, osm from pois where name in ('Victoria Park', 'Waterloo Park', 'Nowhere At All') order by osm

select name, osm from pois where name = null

-- differs: match, new (#1331)
select count(*) from pois where name match 'tim hortons'

select name, osm from pois where name like 'waterloo%' and name like '%school' order by osm

select * from addresses where number = '35' and within(geom, 'Kitchener')

select number, street, city, osm, kind, town, region, country, geom from addresses where number = '100' and street = 'University Avenue West' and within(geom, 'Waterloo, Ontario')

select number, osm, lon, lat from addresses where street = 'King Street North' and within(geom, 'Waterloo, Ontario')

select number, city from addresses where street like 'king%' and within(geom, 'Waterloo, Ontario') order by number, city, osm

select count(*), count(distinct street), count(kind), count(osm), sum(lon) from addresses where within(geom, 'Kitchener')

select kind, count(*) n from addresses where within(geom, 'Waterloo, Ontario') group by 1 order by n desc, kind

select number, street from addresses where within(geom, around('{"type":"Point","coordinates":[-80.52,43.46]}', 150))

select number, street, osm from addresses where number like '%-%' and within(geom, 'Waterloo, Ontario')

select number, street from addresses where number in ('1', '3', '5') and street like 'young%' and within(geom, 'Waterloo, Ontario')

select number, street from addresses where street = 'King Street North'

select * from addresses

select count(*) from addresses where lon between -80.5 and -80.45 and lat > 43.4 and lat < 43.45

select p.name, a.number, a.street from pois p join addresses a on a.osm = p.osm and within(a.geom, 'Waterloo, Ontario') where p.tags ->> 'amenity' = 'library' and within(p.geom, 'Waterloo, Ontario')

select p.name, p.tags ->> 'website' w from pois p where p.name like 'waterloo pub%' and p.tags ->> 'amenity' is not null and within(p.geom, 'Waterloo, Ontario') order by 1, 2

select number, street from addresses where within(geom, 'Waterloo, Ontario') and exists (select 1 from pois n where n.name = street) order by number, street limit 5

-- pois by a name and nowhere: read where the name index finds it (#1331); the same rows as all of the cut's
select osm, name from pois where name = 'Iron Horse Trail' order by osm

select osm from pois where name = 'Grand River' and has_tag(tags, 'waterway') order by osm

select count(*) from pois where name = 'Tim Hortons'

select distinct p.osm from pois n join pois p on p.name = n.name where n.name like 'victoria park%' order by 1

select osm from pois where name = 'Laurel Creek' and tags ->> 'waterway' in ('stream', 'river') order by osm

select osm from pois where name = '!!!'

-- (Every name of the cut's, each through the name index: what that misses of all its rows. With
-- the index of the builder before, the same, so a change to its rows can't miss any, #1331.)
select count(*) from (select name, osm from pois where name is not null except select p.name, p.osm from (select distinct name from pois where name is not null) d join pois p on p.name = d.name)
