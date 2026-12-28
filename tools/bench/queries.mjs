// The benchmark's queries (#807): each in our SQL page's SQL, and in DuckDB SQL over
// Layercake's and Overture's GeoParquet. null: that format can't answer it (why, in `gaps`).
// Files are tokens, so one query runs on either copy (tools/bench/duckdb.mjs files):
//   {lc:LAYER}       a Layercake layer: pois, highways, buildings, boundaries, parks, ...
//   {ov:THEME/TYPE}  an Overture type: places/place, base/infrastructure, ...
//   {ov:THEME/TYPE@W,S,E,N}  the same, in a box (ov()): remote, only the files whose STAC bbox
//                    meets it, as a client that reads Overture's catalogue first would
// The region is Ontario: OpenPlanetData's CA-ON GOB and PBF of 2026-12-13, and Overture's
// 2026-12-16.0 cut to Ontario. Boxes are [west, south, east, north].

export const BOXES = {
  kitchener: [-80.57, 43.38, -80.4, 43.5],
  ontario: [-95.2, 41.6, -74.3, 57],
  toronto: [-79.42, 43.63, -79.35, 43.68], // downtown
  downtown: [-80.5, 43.445, -80.48, 43.458], // Kitchener's
  golden: [-80.6, 43.3, -78.8, 44.1], // the Golden Horseshoe: Kitchener to Toronto to Oshawa
  planet: [-180, -90, 180, 90],
};

// Ours: a box as lon and lat ranges; as a GeoJSON polygon, for intersects().
const lonlat = ([w, s, e, n], t = "") => `${t}lon between ${w} and ${e} and ${t}lat between ${s} and ${n}`;
const polygon = ([w, s, e, n]) => JSON.stringify({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
// GeoParquet: a box against a row's bbox column (what row-group stats can skip by).
const meets = ([w, s, e, n], t = "") => `${t}bbox.xmin <= ${e} and ${t}bbox.xmax >= ${w} and ${t}bbox.ymin <= ${n} and ${t}bbox.ymax >= ${s}`;

// An Overture type, in the box its query keeps to.
const ov = (type, box) => `'{ov:${type}@${box.join(",")}}'`;

const K = BOXES.kitchener, O = BOXES.ontario, T = BOXES.toronto, D = BOXES.downtown, G = BOXES.golden, P = BOXES.planet;

export const QUERIES = [
  {
    id: "1-cafes-small-box",
    title: "Cafes in Kitchener",
    ours: `select name, lon, lat from pois where tags ->> 'amenity' = 'cafe' and ${lonlat(K)}`,
    layercake: `select name[1] as name, st_x(st_centroid(geometry)) as lon, st_y(st_centroid(geometry)) as lat
from '{lc:pois}' where amenity = 'cafe' and ${meets(K)}`,
    // (Overture's places are mostly not OSM's: its own categories.)
    overture: `select names.primary as name, st_x(geometry) as lon, st_y(geometry) as lat
from ${ov("places/place", K)} where basic_category in ('cafe', 'coffee_shop') and ${meets(K)}`,
  },
  {
    id: "2-hospitals-big-box",
    title: "Hospitals in Ontario",
    ours: `select name, lon, lat from pois where tags ->> 'amenity' = 'hospital' and ${lonlat(O)}`,
    layercake: `select name[1] as name, st_x(st_centroid(geometry)) as lon, st_y(st_centroid(geometry)) as lat
from '{lc:pois}' where amenity = 'hospital' and ${meets(O)}`,
    overture: `select names.primary as name, st_x(geometry) as lon, st_y(geometry) as lat
from ${ov("places/place", O)} where basic_category = 'hospital' and ${meets(O)}`,
  },
  {
    id: "3-rare-tag-anywhere",
    title: "Planetariums, with no box",
    ours: `select name, lon, lat from pois where has_tag(tags, 'amenity=planetarium')`,
    layercake: `select name[1] as name, st_x(st_centroid(geometry)) as lon, st_y(st_centroid(geometry)) as lat
from '{lc:pois}' where amenity = 'planetarium'`,
    overture: `select names.primary as name, st_x(geometry) as lon, st_y(geometry) as lat
from '{ov:places/place}' where basic_category = 'planetarium'`,
  },
  {
    id: "4a-relation-by-id",
    title: "Kitchener's boundary relation, r2062153, by its id alone",
    ours: `select name, osm, shape from pois where osm = 'r2062153'`,
    layercake: `select name[1] as name, id, geometry from '{lc:boundaries}' where type = 'relation' and id = 2062153`,
    // (An OSM id is only in sources[].record_id: "r2062153@12".)
    overture: `select names.primary as name, id, geometry from '{ov:divisions/division_area}'
where len(list_filter(sources, lambda s: s.record_id like 'r2062153@%')) > 0`,
  },
  {
    id: "4b-way-by-id",
    title: "A King Street West way, w85624828, by its id alone",
    ours: null,
    layercake: `select name, id, geometry from '{lc:highways}' where type = 'way' and id = 85624828`,
    overture: `select names.primary as name, id, geometry from '{ov:transportation/segment}'
where len(list_filter(sources, lambda s: s.record_id like 'w85624828@%')) > 0`,
  },
  {
    id: "5-name-prefix",
    title: "Things called Victoria Park…",
    ours: `select name, osm, osm_summary(tags) as kind, lon, lat from pois where name like 'victoria park%'`,
    layercake: `select 'pois' as layer, name[1] as name, type, id from '{lc:pois}' where lower(name[1]) like 'victoria park%'
union all select 'parks', name[1], type, id from '{lc:parks}' where lower(name[1]) like 'victoria park%'
union all select 'highways', name, type, id from '{lc:highways}' where lower(name) like 'victoria park%'`,
    overture: `select 'place' as type, names.primary as name, id from '{ov:places/place}' where lower(names.primary) like 'victoria park%'
union all select 'land_use', names.primary, id from '{ov:base/land_use}' where lower(names.primary) like 'victoria park%'
union all select 'segment', names.primary, id from '{ov:transportation/segment}' where lower(names.primary) like 'victoria park%'`,
  },
  {
    id: "6-bike-parking-near-stations",
    title: "Bike parking capacity within 100 m of each station, downtown Toronto",
    ours: `with station as materialized (
  select osm, name, geom from pois
  where tags ->> 'railway' in ('station', 'halt') and ${lonlat(T)})
select sum(cast(b.tags ->> 'capacity' as integer)) as cap, s.name as station, s.geom
from station s, pois b
where b.tags ->> 'amenity' = 'bicycle_parking' and within(b.geom, around(s.geom, 100))
group by s.osm`,
    layercake: null,
    overture: `with station as (
  select id, names.primary as name, geometry from ${ov("base/infrastructure", T)}
  where class in ('railway_station', 'subway_station') and ${meets(T)}),
bike as (
  select try_cast(source_tags['capacity'] as integer) as cap, geometry from ${ov("base/infrastructure", [T[0] - 0.002, T[1] - 0.001, T[2] + 0.002, T[3] + 0.001])}
  where class = 'bicycle_parking' and ${meets([T[0] - 0.002, T[1] - 0.001, T[2] + 0.002, T[3] + 0.001])})
select sum(b.cap) as cap, s.name as station
from station s, bike b
where st_distance_sphere(st_centroid(s.geometry), st_centroid(b.geometry)) <= 100
group by s.id, s.name`,
  },
  {
    id: "7-highway-length",
    title: "Highway length by type, Kitchener",
    ours: `select sum(line_length(shape)) as metres, tags ->> 'highway' as highway
from pois
where tags ->> 'highway' is not null and intersects(shape, '${polygon(K)}')
  and json_extract(shape, '$.type') in ('LineString', 'MultiLineString')
group by highway order by metres desc`,
    layercake: `select sum(st_length_spheroid(geometry)) as metres, highway
from '{lc:highways}'
where ${meets(K)} and st_geometrytype(geometry) in ('LINESTRING', 'MULTILINESTRING')
group by highway order by metres desc`,
    overture: `select sum(st_length_spheroid(geometry)) as metres, class as highway
from ${ov("transportation/segment", K)}
where subtype = 'road' and ${meets(K)}
group by highway order by metres desc`,
  },
  {
    id: "8a-route-stops",
    title: "ION's stops, in order (r6885375)",
    ours: `select row_number() over (order by m.key) as n, stop.name, stop.lon, stop.lat
from pois ion, json_each(ion.members) m, pois stop
where ion.osm = 'r6885375' and m.value ->> 'role' = 'stop'
  and stop.tags ->> 'public_transport' = 'stop_position' and ${lonlat(K, "stop.")}
  and stop.osm = m.value ->> 'osm'
order by m.key`,
    layercake: null,
    overture: null,
  },
  {
    id: "8b-route-ways",
    title: "Highway 401's ways (r1248024)",
    ours: `select count(*) as ways, sum(json_array_length(r.members)) as members
from pois r, json_each(r.members) m
where r.osm = 'r1248024' and m.value ->> 'osm' like 'w%'`,
    layercake: null,
    // (By the route's network and ref: Overture keeps no relation id.)
    overture: `select count(*) as segments, sum(st_length_spheroid(geometry)) as metres
from '{ov:transportation/segment}'
where len(list_filter(routes, lambda r: r.network = 'CA:ON:primary' and r.ref = '401')) > 0`,
  },
  {
    id: "9-buildings-full-detail",
    title: "Every building in downtown Kitchener, at full detail",
    ours: `select osm, shape from pois where tags ->> 'building' is not null and ${lonlat(D)}`,
    layercake: `select type, id, geometry from '{lc:buildings}' where ${meets(D)}`,
    overture: `select id, geometry from ${ov("buildings/building", D)} where ${meets(D)}`,
  },
  // Where columns should win: many rows over a big area, and one column over the planet.
  {
    id: "10-buildings-big-area",
    title: "How many buildings in the Golden Horseshoe, and their area",
    ours: `select count(*) as buildings, sum(area(shape)) as m2 from pois where tags ->> 'building' is not null and ${lonlat(G)}`,
    layercake: `select count(*) as buildings, sum(st_area_spheroid(geometry)) as m2 from '{lc:buildings}' where ${meets(G)}`,
    overture: `select count(*) as buildings, sum(st_area_spheroid(geometry)) as m2 from ${ov("buildings/building", G)} where ${meets(G)}`,
  },
  {
    id: "11-cafes-planet",
    title: "How many cafes on the planet",
    ours: `select count(*) as cafes from pois where tags ->> 'amenity' = 'cafe' and ${lonlat(P)}`,
    layercake: `select count(*) as cafes from '{lc:pois}' where amenity = 'cafe'`,
    overture: `select count(*) as cafes from '{ov:places/place}' where basic_category in ('cafe', 'coffee_shop')`,
  },
];

// Why a format has no query for one.
export const GAPS = {
  "4b-way-by-id": { ours: "a way by its id needs its tag and a box till #798" },
  "6-bike-parking-near-stations": { layercake: "no railway layer for the stations, and no capacity column in pois" },
  "8a-route-stops": { layercake: "no relations or members", overture: "its routes are road routes only, with no stops" },
  "8b-route-ways": { layercake: "no relations or members" },
};
