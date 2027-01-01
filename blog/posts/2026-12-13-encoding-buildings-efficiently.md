---
title: "Encoding buildings efficiently"
date: 2026-12-13
description: "Mitigating the cost of building geometry by exploring alternate representations."
---

Realistic building footprints make maps come alive much more than a single dot.

They are the [most popular feature in OSM](https://taginfo.openstreetmap.org/tags), by a long shot.

![Bar chart: OSM objects tagged building at each year end, 2007 to 2026, rising to 717 million](https://files.furfle.com/site/blog/osm-buildings-by-year.e079270f2b.webp "Data from [taginfo](https://taginfo.openstreetmap.org/keys/building#chronology), net count at each year end")

They come with a real download cost: in a PBF file covering France, they occupy about 48% of bytes.

## Vector tiles

Rather than Furfle Maps indexing buildings, could we retrieve them from the basemap?

### OpenFreeMap

I explored the idea, starting with OpenFreeMap's OpenMapTiles-based schema. It had one big drawback: many buildings get merged into a single MultiPolygon feature, even at z14, the highest zoom. It’s possible to disentangle them, if you [get creative with what you use as a join key](https://www.furfle.com/blog/goblin-mode#buildings).

### Protomaps

Protomaps offers almost full fidelity with no merging at its highest zoom level of z15.

In exchange, though, you'd also have to host the Protomaps files yourself (or use their hosted service, which has tile limits and a several-month-stale build). I'm too cheap for that.

## Store our own geometry

Borrowing geometry from the vector tiles works, but can mean fetching and decoding *lots* of z14 tiles. That’s an OK tradeoff for things that are low propensity to be mapped.

For things that are more likely to be mapped (`stores`, etc), storing our own geometry ensures a speedy experience.

### Coarser geometry where possible

We can save a bit by compromising on accuracy. OSM has, roughly, 1.1 cm resolution. For my hometown of Waterloo, it costs about 1.8 MB to store.

If we naively adopt a 2 m resolution, what happens?

![A Waterloo backyard shed vanishes on a 2 m grid](https://files.furfle.com/site/blog/shed-2m-grid.1af1968bb2.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

Huge space savings: down to 0.57 MB.

But small sheds are lost because they can literally no longer be represented with the new coordinate system. Also buildings lose their right angles, which looks a little wonky.

One problem at a time. What if we default to 2 m, but fall back to 1 m for shapes that would be lost?

![The same shed kept by falling back to 1 m](https://files.furfle.com/site/blog/shed-1m-fallback.f71bac2569.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

OK, better and basically the same size. Still looks a bit wonky, though.

### Simplified geometry for more savings

Coarser geometry decreases the cost of storing a node, but doesn't decrease the number of nodes we store.

Next, I wondered: could we also simplify the geometry?

![Buildings in Whistler: simplified outlines over the basemap at z19](https://files.furfle.com/site/blog/whistler-simplified.d18b553f4c.webp "osm")

Yikes. It gets us down to 0.47 MB, but in addition to looking wonky due to not having right angles, buildings that aren't simple rectangles stop looking like their true shapes at all. Maybe we need a different approach altogether.

### Smarter encoding instead of simplification

The simplification we used was [Douglas–Peucker](https://en.wikipedia.org/wiki/Ramer%E2%80%93Douglas%E2%80%93Peucker_algorithm). It works well for natural shapes and large political boundaries, but fails for small man-made constructs. Instead, we can exploit the fact that these kinds of objects tend to have lots of right angles (there’s literally [built-in support in JOSM for it](https://josm.openstreetmap.de/wiki/Help/Action/OrthogonalizeShape)!). Rather than encoding the points that represent the building, we can express it as a starting angle, then a sequence of runs and right-angle turns:

![A Whistler house: OSM, 5 m simplify on a 1 m grid, right angles](https://files.furfle.com/site/blog/whistler-right-angles.208bcce45f.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

It looks so much better!

But what does it cost?

| Encoding (Waterloo) | Size | Lost | Off by (90%) | Still square |
| --- | --- | --- | --- | --- |
| OSM (~1 cm) | 1.83 MB | 0 | 0 m | 100% |
| 1 m grid | 0.70 MB | 0 | 0.6 m | 27% |
| 2 m grid | 0.57 MB | 41 | 1.2 m | 15% |
| 2 m grid, 1 m fallback | 0.57 MB | 0 | 1.2 m | 15% |
| 1 m + simplify to 5 m | 0.47 MB | 0 | 3.0 m | 30% |
| Right angles, 0.5 m steps | 0.58 MB | 0 | 0.3 m | 99% |

Not bad! Right-angle-run encoding costs a little more (0.57 MB vs 0.47 MB) than the wonky building encoding, but buys a lot of accuracy.

Compared against raw OSM encoding, it's about 70% cheaper for comparable accuracy.

Here's a few buildings from Waterloo, shown as their raw OSM outline (black), their coarser geometry with simplification (red), and the final version, which uses the right-angle-run encoding where suitable, or just coarser geometry if not (blue):

![Nine Waterloo buildings: OSM outline, 5 m simplify on a 1 m grid, and right angles](https://files.furfle.com/site/blog/right-angles-nine.fccaa0b679.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")
