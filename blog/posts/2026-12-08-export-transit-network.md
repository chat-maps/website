---
title: "Use case: export transit network as GeoJSON"
date: 2026-12-08
description: "A motivating example: make exporting GIS layers more user friendly."
---

*A motivating example: make exporting GIS layers more user friendly.*

[OpenStreetMap](https://www.openstreetmap.org/) is incredibly cool. An army of volunteers has built a database covering all sorts of things, free for you to use and adapt.

One challenge is... well... it's kind of hard to use.

First, you need to understand the schema. OSM uses a tagging system of key/value pairs. Want to describe a Catholic church? Ah, that's `amenity=`[`place_of_worship`](https://wiki.openstreetmap.org/wiki/Tag:amenity%3Dplace_of_worship), `religion=`[`christian`](https://wiki.openstreetmap.org/wiki/Tag:religion%3Dchristian) and `denomination=`[`catholic`](https://wiki.openstreetmap.org/wiki/Tag:denomination%3Dcatholic).

Then, you need to understand how to query the database. PBFs? Overpass QL?

For example, someone recently asked [how to export the data behind a bus route map for Lexington, KY](https://www.reddit.com/r/openstreetmap/comments/1yejjub/request_bus_route_map_of_lexington_ky/).

The first response was "use overpass turbo".

That's true, as far as it goes. It ignores that there is a long-standing issue where the public-facing Overpass servers are overloaded and often respond with errors.

It also ignores that writing an Overpass QL query is... uh, tricky.

A bus network is one of the easier queries, and it still looks like:

```
[out:json];
relation["type"="route"]["route"="bus"]({{bbox}});
out geom;
```

What if you could instead use a map, navigate to Lexington, KY and just ask `show transit routes`, confirm it shows what you wanted, then click to export as GeoJSON suitable for further processing?

![Chat Maps showing Lexington's transit network: 63 bus routes, each in its own colour](https://chat-maps-r2.cldellow.com/site/blog/lexington-transit-network.4fdc9ad322.webp)
