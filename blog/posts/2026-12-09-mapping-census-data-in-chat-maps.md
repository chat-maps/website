---
title: Mapping census data in Chat Maps
date: 2026-12-09T12:00
description: "Nerding out with data from the Chief Statistician of Canada."
---

I've long been fascinated by StatsCan's census data. In 2018, I wrote a [sqlite extension to read parquet files](https://cldellow.com/2018/06/22/sqlite-parquet-vtable.html) just so I could futz around with census data.

Naturally, the next step is expanding that to Chat Maps.

There's not much to say: support is a plugin that exposes [block](https://www12.statcan.gc.ca/census-recensement/2021/ref/dict/az/definition-eng.cfm?ID=geo014)-, [dissemination area](https://www12.statcan.gc.ca/census-recensement/2021/ref/dict/az/definition-eng.cfm?ID=geo021)- and [census tract](https://www12.statcan.gc.ca/census-recensement/2021/ref/dict/az/definition-eng.cfm?ID=geo013)-level data for the [2021 Census](https://www12.statcan.gc.ca/census-recensement/index-eng.cfm).

It enables a few things.

## Population heatmaps

Block-level data is the most granular, but only has population data. It's well-suited for a heatmap of density, given by `population density`:

![Selection_971.png](https://chat-maps-r2.cldellow.com/site/blog/victoria-population-heatmap.0ab6019846.webp)

## Dot maps

[Dot maps](https://en.wikipedia.org/wiki/Dot_distribution_map) for categorical data, like `renters and owners as dots`, with renters in orange and owners in blue:

![Selection_972.png](https://chat-maps-r2.cldellow.com/site/blog/victoria-renters-owners-dots.d0c2648589.webp)

Dot maps also make the city's commercial spaces and parks much more obvious -- Victoria's Beacon Hill is empty, as is the Uptown shopping area.

## [Choropleths](https://en.wikipedia.org/wiki/Choropleth_map)

Dissemination areas can be drawn and then coloured by numeric bins. `active commuters`  shows which neighbourhoods commute with only two feet and a heartbeat:

![Selection_973.png](https://chat-maps-r2.cldellow.com/site/blog/victoria-active-commuters.a4ce48c576.webp)

## Combining it with OSM data

Of course, if you just wanted to visualize census data, you can do that on [StatsCan's website](https://www.statcan.gc.ca/).

Mixing it with OSM data is where it really shines.

For example, I'm thinking of moving to Victoria. I know I want to be close to transit with frequent service and green spaces, but also don't want to be in a super dense part of town.

The map below is a dot plot to get a sense of density, then `buses by frequency` (darker is better), as well as `parks in green`.

![Selection_976.png](https://chat-maps-r2.cldellow.com/site/blog/victoria-dots-buses-parks.b1c9c9f71d.webp)

Immediately I can tell:

- James Bay is probably out, bus service sucks
- Downtown is too dense, likely a bunch of towers
- Vic West looks pretty promising

## Conclusion

Census data is fun to poke around in, and can be more than a toy depending on your needs. The integration is still in its early days, getting the trigger words to be discoverable is something that needs a lot more work. As always, feedback welcome.

*Maps copyright OpenStreetMap contributors; census data from Statistics Canada 2021 Census.*
