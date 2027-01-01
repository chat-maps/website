---
title: Groceries, pharmacies and hardware stores
date: 2026-12-07T23:00
---

`groceries in chatel` is a reasonable thing to want to map.

Having visited there recently, I was astonished to learn... there are actually no grocery stores in Châtel!

Of course, what this actually means is there are no [`shop=supermarket`](https://wiki.openstreetmap.org/wiki/Tag:shop%3Dsupermarket) stores. There *is* a Casino Shop and a Sherpa, both tagged as [`shop=convenience`](https://wiki.openstreetmap.org/wiki/Tag:shop%3Dconvenience).

This is where the rubber meets the road with OSM: mappers have an intricate taxonomy they use to describe the world, and it doesn't always map cleanly to our mental models.

I faced a dilemma: do I just shoehorn `shop=convenience` into the grocery layer? Would that result in 7-11s showing up in Canada, which would *definitely* be wrong? Do I just special case Sherpa and Casino Shop?

No, of course not. I let the data decide. Analyzing the entire planet by country, I looked for brands who were mapped inconsistently as `shop=supermarket` and `shop=convenience`.

This turned up strong evidence that certain brands ought to be treated as grocery stores, despite being tagged as convenience stores.

In France: Carrefour City, Casino Shop, Intermarché Express.

In the UK: Tesco Express and Sainsbury's Local.

In the USA: Kroger and Safeway. (These are likely truly mistagged, not just a philosophical disagreement on how they ought to be tagged!)

Most importantly: no Circle-Ks, 7-11s or Couche-Tards!

A similar issue was present for [`amenity=pharmacy`](https://wiki.openstreetmap.org/wiki/Tag:amenity%3Dpharmacy) and [`shop=chemist`](https://wiki.openstreetmap.org/wiki/Tag:shop%3Dchemist), as well as for [`shop=hardware`](https://wiki.openstreetmap.org/wiki/Tag:shop%3Dhardware) and [`shop=doityourself`](https://wiki.openstreetmap.org/wiki/Tag:shop%3Ddoityourself). The same solution rescued a sea of Walgreens, CVSes, and hardware stores from obscurity.

This is the beauty of the OSM model: mappers map what they see, renderers like Furfle Maps get to choose how to interpret it.

The final results are used in production's [brand-lists.json](https://github.com/furflehq/website/blob/main/data/brand-lists.json). You can see them in the interactive table below:

<div id="brand-lists"></div>
<script type="module" src="/blog/brand-lists.js"></script>
