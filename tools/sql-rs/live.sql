-- Queries of the live planet, for compare.mjs live: big places, tags anywhere, tags that aren't kinds.

select osm, name, geom, size_m2, tags from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'Ontario')

select * from pois where tags ->> 'amenity' = 'embassy' and within(geom, 'Canada')

select osm, name, shape from pois where tags ->> 'aeroway' = 'aerodrome' and within(geom, 'Ontario')

select count(*), sum(size_m2) from pois where tags ->> 'leisure' = 'golf_course' and within(geom, 'Ohio')

select osm, name, geom from pois where tags ->> 'tourism' in ('museum', 'gallery') and within(geom, 'Switzerland')

select osm, name, popularity from pois where tags ->> 'tourism' = 'zoo' and tags ->> 'name' is not null and within(geom, 'Germany') order by popularity desc, osm

select osm, name from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'cuisine' = 'ice_cream' and within(geom, 'Denmark')

select osm, name, geom, size_m2 from pois where tags ->> 'natural' = 'peak' and lat between 45 and 48 and lon between 5 and 11

select osm, name from pois where tags ->> 'railway' = 'station' and within(geom, 'Ontario')

select osm, shape from pois where tags ->> 'route' = 'ferry' and within(geom, 'British Columbia')

select osm, name, geom, tags from pois where tags ->> 'leisure' = 'ice_rink' and within(geom, 'Quebec')

select osm, name from pois where tags ->> 'amenity' = 'cafe' and within(geom, 'New York')

select osm, name, geom, tags from pois where tags ->> 'vending' = 'cheese'

select osm from pois where has_tag(tags, 'vending~cheese')

select osm, name, geom, size_m2 from pois where tags ->> 'brand:wikidata' = 'Q175106' and within(geom, 'Alberta')

select osm, name, geom from pois where tags ->> 'brand' = 'Tim Hortons' and within(geom, 'Quebec')

select osm, name, shape from pois where tags ->> 'aerialway' = 'zip_line' and tags ->> 'name' = 'Zip Line'

select osm, name from pois where tags ->> 'wikidata' = 'Q243'

select osm, name, geom from pois where tags ->> 'amenity' = 'cafe' and tags ->> 'brand' = 'Second Cup'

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

select osm, name, size_m2 from pois where tags ->> 'wetland' = 'bog' and within(geom, 'Wales')
