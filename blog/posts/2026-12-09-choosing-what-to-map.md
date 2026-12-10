---
title: Choosing what to map
date: 2026-12-09
description: "How Chat Maps helps you pick the extents of your map."
---

The first step in making a map is defining the area of interest. Chat Maps' goal is to make it easy to tweak the area of interest - just say the first thing that comes to mind, and it'll guide you to a reasonable choice.

It matters because Chat Maps is built on [GeoDesk's GOB files](https://docs.geodesk.com/why-geodesk). These are heavyweight, as they're essentially raw OSM data with no filtering. Your experience as an author will be best if we err on the side of picking a small area, but make it easy to adjust.

Chat Maps enables that in a few different ways.

## Basic usage: map a medium-sized city

`parks in kitchener` just plops Kitchener into frame and shows you parks. There's no performance issue.

![Selection_956.png](https://chat-maps-r2.cldellow.com/site/blog/kitchener-parks.23e9c5456e.webp)

## Objects that straddle boundaries

Kitchener is actually one of three cities that make up the Tri-Cities. The others are Waterloo and Cambridge (a city which is, itself, composed of Galt, Hespeler and Preston -- recursion!).

Services in the cities have become intertwined over time.

`transit in kitchener` realizes that showing just Kitchener might be suboptimal -- you won't see how the transit lines run into adjacent communities.

It prompts you, in somewhat broken English:

![Selection_957.png](https://chat-maps-r2.cldellow.com/site/blog/kitchener-transit-prompt.14ffff61b6.webp)

If you accept the suggestion, your map extent increases, resulting in a correct system map:

![Selection_958.png](https://chat-maps-r2.cldellow.com/site/blog/waterloo-region-transit.7a29dd6490.webp)

## Large cities

Some cities are just sprawling metropolises. When you try to map them, Chat Maps will let you...but first it'll confirm that's what you really want, as it does in the case of Toronto:

![Selection_961.png](https://chat-maps-r2.cldellow.com/site/blog/toronto-prompt.91194e8f33.webp)

Hovering the buttons shows previews to communicate the granularity being proposed.

For example, if you were to click "5 districts and the rest", you'd see, roughly, the pre-amalgamation cities, and could pick which to include or exclude:

![Selection_962.png](https://chat-maps-r2.cldellow.com/site/blog/toronto-five-districts.d7bb88f2e5.webp)

Similarly for wards, if politics is more your jam:

![Selection_963.png](https://chat-maps-r2.cldellow.com/site/blog/toronto-wards.937d87cf60.webp)

Or districts, if neighbourhoods are your focus:

![Selection_966.png](https://chat-maps-r2.cldellow.com/site/blog/toronto-neighbourhoods.3cfd1fbe82.webp)

Of course, you could always jump straight to the area of interest, for example by starting with `schools in east york`

## Downtowns

`downtown <city name>` is another popular target for mappers.

Sometimes, the city has an administrative boundary in OSM that is suitably named -- `Downtown`, `Central Business District`, `Centre-ville` and so on.

`downtown victoria`, for example, is [relation 3431131](https://www.openstreetmap.org/relation/3431131#map=14/48.42473/-123.36232&layers=Y), so it shows:

![Selection_968.png](https://chat-maps-r2.cldellow.com/site/blog/downtown-victoria.e0b4fbb5bb.webp)

Chicago lacks a clearly labeled downtown, so Chat Maps takes a guess by gluing together some candidate districts based on heuristics. You can adjust its proposal before starting to map, as you might want to do here -- the Loop alone is likely what most people would want:

![Selection_969.png](https://chat-maps-r2.cldellow.com/site/blog/downtown-chicago.3dcff9d530.webp)

And Seattle, tech utopia that it is, doesn't have any neighbourhood relations mapped as polygons in OSM. So Chat Maps just takes a stab at a circle around the centre of Seattle, with options to adjust it to be larger or smaller:

![Selection_970.png](https://chat-maps-r2.cldellow.com/site/blog/downtown-seattle.9f8b480b38.webp)

## Conclusion

These little affordances have built up over time as I used the app. I imagine there are still rough edges to be smoothed out. If you notice one, let me know.
