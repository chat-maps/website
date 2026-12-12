---
title: "`@cldellow/places`: a reusable autosuggest/boundary library"
date: 2026-12-12
description: "Introducing @cldellow/places, an npm package for querying OSM data."
---

Many of my projects are built by freeloading on GitHub's generous Action compute allowance for public projects. They publish static datasets to R2 (like my [autosuggest service](https://www.furfle.com/blog/building-serverless-autosuggest)) which are then consumed in the browser, with no long-lived servers needed.

I've often wondered if other people could use these. A [recent discussion in the OSM forum](https://community.openstreetmap.org/t/current-and-future-osm-querying-tools-overpass-and-alternatives-for-public-applications/150989/40) gave me the kick in the pants needed to actually package something up.

[`@cldellow/places`](https://www.npmjs.com/package/@cldellow/places) is now available on npm.

It provides a browser-based API, or an `npx` CLI wrapper.

See the [package page](https://www.npmjs.com/package/@cldellow/places) for more info, or visit [the demo page](https://chat-maps.github.io/data-places/demo/) to get a sense of what's available.
