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

-- differs: address, new (address match)
select osm, address from pois where address match '35 kitchener' order by osm

-- differs: address, new (address match)
select address, osm, geom from pois where address match '100 university ave w waterloo' order by osm

-- differs: address, new (address match)
select address, osm, lon, lat from pois where address match 'king st n' and within(geom, 'Waterloo, Ontario') order by osm

-- differs: address, new (address match)
select address from pois where address match 'kin*' and within(geom, 'Waterloo, Ontario') order by address, osm

-- differs: address, new (address match)
select count(*), count(distinct tags ->> 'addr:street') from pois where address match 'kitchener'

-- differs: address, new (address match)
select osm_summary(tags) k, count(*) n from pois where address match 'waterloo ontario' group by 1 order by n desc, k limit 10

select tags ->> 'addr:housenumber', tags ->> 'addr:street' from pois where tags ->> 'addr:housenumber' is not null and within(geom, around('{"type":"Point","coordinates":[-80.52,43.46]}', 150)) order by 2, 1

select tags ->> 'addr:housenumber', osm from pois where tags ->> 'addr:housenumber' like '%-%' and within(geom, 'Waterloo, Ontario') order by osm

-- differs: address, new (address match)
select address from pois where (address match '1 young' or address match '3 young' or address match '5 young') and within(geom, 'Waterloo, Ontario') order by address

-- differs: address, new (address match)
select count(*) from pois where address match 'king street north'

select * from crossings

-- differs: address, new (address match)
select count(*) from pois where address match 'kitchener' and lon between -80.5 and -80.45 and lat > 43.4 and lat < 43.45

-- differs: address, new (address match)
select name, address from pois where tags ->> 'amenity' = 'library' and within(geom, 'Waterloo, Ontario') order by name

select p.name, p.tags ->> 'website' w from pois p where p.name like 'waterloo pub%' and p.tags ->> 'amenity' is not null and within(p.geom, 'Waterloo, Ontario') order by 1, 2

-- differs: address, new (address match)
select address from pois a where address match 'waterloo' and exists (select 1 from pois n where n.name = a.tags ->> 'addr:street' and within(n.geom, 'Waterloo, Ontario')) order by address limit 5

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

-- a name's most popular first, by the name index's popularity (#1483)
select popularity from pois where name like 'w%' order by popularity desc limit 5

select popularity, count(*) over () from pois where name = 'King Street North' order by popularity desc limit 3
