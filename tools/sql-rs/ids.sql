-- By id alone.
select osm, name, tags, popularity, size_m2, lon, lat, shape, members, parents, junctions from pois where osm = 'r9940'

select osm, name, tags, size_m2, lon, lat, shape, parents, junctions from pois where osm = 'w4004742'

select osm, name, tags, size_m2, lon, lat, geom, shape, parents from pois where osm in ('n1363947712', 'w16999129', 'r1205151', 'w1') order by osm

-- differs: one that's no id is an error to the JS engine, and no row here
select osm from pois where osm in ('r9940', 'r15772243x')

-- A country: its shape kept apart.
select osm, name, size_m2, lon, lat, length(shape) from pois where osm = 'r2202162'

select osm, name from pois where osm = 'r9940' and tags ->> 'amenity' = 'cafe'

select osm, name from pois where osm = 'r7515426' and has_tag(tags, 'tourism=museum')

select name from pois where osm = null

-- In a box: the box's.
select osm, name from pois where osm = 'r7515426' and within(geom, 'Paris') and has_tag(tags, 'tourism')

-- An or, and a join by id.
select osm, name from pois where osm = 'r7515426' or osm = 'r1205151' order by osm

select n.name, p.osm, p.lon, p.tags ->> 'building' from names n join pois p on p.osm = n.osm where n.name = 'Conestoga Mall' order by p.osm

select p.osm, p.name, m.value ->> 'role' from pois r, json_each(r.members) m join pois p on p.osm = m.value ->> 'osm' where r.osm = 'r11494332' order by p.osm

-- Their own shapes as places: a park's, a building's, a museum's.
select osm, name from pois where within(geom, 'r7515426') and tags ->> 'tourism' = 'artwork' order by osm

select count(*) from pois where within(geom, 'r7515426') and has_tag(tags, 'tourism')

select count(*) from pois where within(geom, 'w95766987') and has_tag(tags, 'amenity')

select osm, name from pois where intersects(shape, 'w95766987') and has_tag(tags, 'building') order by osm

select length(outline('r7515426')), outline('w95766987')

-- No area; no such one.
select count(*) from pois where within(geom, 'r11494332') and has_tag(tags, 'amenity')

select count(*) from pois where within(geom, 'w4004742') and has_tag(tags, 'amenity')

select count(*) from pois where within(geom, 'r2234509') and has_tag(tags, 'amenity')

select count(*) from pois where within(geom, 'r99999999999') and has_tag(tags, 'amenity')

select count(*) from pois where within(geom, 'n1') and has_tag(tags, 'amenity')

-- differs: a boundary that doesn't close has what lines the JS engine happens to read, and here no shape (#1090)
select osm, shape is null from pois where osm = 'r2234509'

-- differs: a node's popularity by its id alone is null in the JS engine, though 0 in a box
select osm, popularity from pois where osm = 'n1310958252'
