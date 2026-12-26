-- names, addresses and crossings, through both engines: node tools/sql-rs/compare.mjs OTHER CUT names.sql

select * from names where name = 'King Street North'

select * from names where name like 'king st%' and within(geom, 'Waterloo, Ontario')

select name, alias, alias_key, osm from names where alias like 'tim hort%' and within(geom, 'Kitchener')

select name, osm, kind, size_m2, popularity from names where name like '%public library%' and lon between -81 and -80 and lat between 43 and 44

select name, kind, town from names where name like 'conestoga%' and kind = 'amenity=college' order by name, osm

select count(*), count(distinct osm) from names where name like 'w%' and within(geom, 'Kitchener')

select name, osm from names where alias = 'UW' or name = 'University of Waterloo'

select name, osm, lon from names where alias like 'ixpress%' or name = 'iXpress University to Conestoga Station'

select name, alias, osm from names where alias like 'tim hort%' or name like 'tim%'

select name, osm from names where name = 'Café Pyrus' or name like 'cafe p%'

select name, osm, kind from names where name in ('Victoria Park', 'Waterloo Park', 'Nowhere At All')

select name, osm from names where name = null

select name from names where name like '%a_b%'

select * from names

select name, osm from names where name like 'waterloo%' and name like '%school' order by osm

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

select n.name, p.tags ->> 'website' w from names n, pois p where n.name like 'waterloo pub%' and p.osm = n.osm and p.tags ->> 'amenity' is not null and within(p.geom, 'Waterloo, Ontario')

select number, street from addresses where within(geom, 'Waterloo, Ontario') and exists (select 1 from names n where n.name = street) order by number, street limit 5
