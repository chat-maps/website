---
title: "Introducing Furfle SQL"
date: 2026-12-20
description: "Query OSM data using SQL in the browser, with no database server."
---

*I released a way to query OSM objects using SQL, entirely in the browser, without a database server: [Furfle SQL](https://www.furfle.com/sql). There's a [help guide with examples](https://www.furfle.com/sql/help). There's also a [CLI tool](https://www.furfle.com/blog/furfle-cli).*

Furfle Maps seemed to work reasonably well on top of [the collection of static files](https://www.furfle.com/blog/serving-static-files).

I wondered...could those files drive other apps? What would be a general-purpose thing that tested their suitability for reuse?

Two things from my past informed where my mind went next:

- a 2018 project where I wrote a [SQLite vtable to add parquet support](https://cldellow.com/2018/06/22/sqlite-parquet-vtable.html) to SQLite
- past use of the [Redash dataviz](https://redash.io/) platform, which is all about turning ad hoc queries into useful charts and tables

Could I create a vtable that exposed OSM data as a SQL database?

## About SQLite and vtables

For people who aren't familiar with it, [SQLite](https://sqlite.org/) is the best thing since sliced bread.

It's a public domain C library that you can integrate into any program, letting it manipulate SQL databases stored on the local disk.

This might not *seem* like a great fit for a collection of static files stored in R2, but it is. Why? Because SQLite has the concept of a [virtual table](https://www.sqlite.org/vtab.html).

Anyone can write some code to expose a dataset to SQLite as a virtual table.

In its simplest form, the table just needs to return data. It can delegate to SQLite for all the other niceties of SQL like filtering and grouping. A valid OSM virtual table could literally return all 12 billion nodes, ways and relations in response to every query and just let SQLite sort it out.

That would be pretty slow.

More advanced implementations can participate in the SQL query planning mechanism to do their work much more efficiently.

## How to structure the database?

I went through a few iterations of what the schema could look like. Initially there were five tables:

- `pois` - a row for every[^1] object in OSM
- `junctions` - a row for every[^2] node that belonged to two or more ways
- `names` - a search index, by name
- `addresses` - a search index, by address
- `crossings` - a search index, by street intersection

After playing with it for several days and trying to draft documentation for it, it seemed like a lot to explain.

Ultimately, I landed on exposing one table: `pois`.

The other tables are mostly still around in the background as implementation details that aren't exposed to the user.

For example, `select * from pois where name match 'cn tower'` uses the old `names` table. Similarly, the old `addresses` table powers `select * from pois where address match '35 dekay'`.

## Did it work?

I think it's surprisingly useful!

The page caches blocks it has read, so if your focus is predominantly in one area, you eventually reach a point where the entire working set is cached and queries are almost instant.

Even without a warm cache, the amount of data transferred to answer common queries is surprisingly small. This query finds the 10 nearest cafes to my house and takes about 980 kilobytes if nothing is cached:

```sql
with layer_home as (
  select * from pois where address match '35 dekay kitchener' limit 1
)
select cafe.osm, cafe.name, cafe.shape, cafe.distance
from layer_home
join nearest('amenity=cafe', layer_home.geom, 10) cafe
```

The result as a table:

| osm | name | shape | distance |
| --- | --- | --- | --- |
| [w148166575](https://www.openstreetmap.org/way/148166575) | Tim Hortons | ...geojson... | 414.99169 |
| [w486857898](https://www.openstreetmap.org/way/486857898) | Cafe Pyrus Outpost | ...geojson... | 597.93016 |
| [n4827592261](https://www.openstreetmap.org/node/4827592261) | Whoopsie Daisy | ...geojson... | 746.54751 |
| [n7830223327](https://www.openstreetmap.org/node/7830223327) | LenJo Bakes | ...geojson... | 778.61955 |
| [n1254638296](https://www.openstreetmap.org/node/1254638296) | Balzac's Coffee | ...geojson... | 878.77747 |
| [n2302019220](https://www.openstreetmap.org/node/2302019220) | Smile Tiger Coffee Roasters | ...geojson... | 918.51293 |
| [n4827612251](https://www.openstreetmap.org/node/4827612251) | Cafe Pyrus | ...geojson... | 974.21475 |
| [n10847030827](https://www.openstreetmap.org/node/10847030827) | Breithaupt Snack Bar | ...geojson... | 1007.56713 |
| [n2098921259](https://www.openstreetmap.org/node/2098921259) | Half Moon | ...geojson... | 1127.54964 |
| [n7042243707](https://www.openstreetmap.org/node/7042243707) | Starbucks | ...geojson... | 1151.00865 |

Or as a map:

![Kitchener, with a green dot for home and blue dots for the 10 nearest cafes](https://files.furfle.com/site/blog/kitchener-nearest-cafes.f0ac619249.webp "osm")

[Try it for yourself](https://www.furfle.com/sql#sql=with%20layer%5Fhome%20as%20%28%0A%20%20select%20%2A%20from%20pois%20where%20address%20match%20%2735%20dekay%20kitchener%27%20limit%201%0A%29%0Aselect%20cafe.osm%2C%20cafe.name%2C%20cafe.shape%2C%20cafe.distance%20from%20layer%5Fhome%0Ajoin%20nearest%28%27amenity%3Dcafe%27%2C%20layer%5Fhome.geom%2C%2010%29%20cafe%0A).

On the one hand, 980 kilobytes *is* sort of a lot to get 10 rows of data.

On the other hand, it's also not really that much. :) On my somewhat crappy 100 mbps connection, that's theoretically less than 100ms of transfer time.

In practice, latency is more important than bandwidth -- and so Furfle SQL does some things to try to lay files out in a way that minimizes requests.

I'll try to write a separate post that contrasts it with other cloud-native approaches, and with other server-first systems.

[^1]: Well, every object that has tags.

[^2]: Well, every node that belongs to two or more ways where at least one such way was part of the road network. This is a mouthful to explain, so its eventual replacement -- `shared_nodes` -- just indexed everything.
