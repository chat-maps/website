---
title: "Goblin mode"
date: 2026-12-15
description: "GOB files are perfect. A little too perfect."
---

*Revised Jan 1, 2027: This fever dream experiment of augmenting a database with information from the basemap was ultimately too insane, and is no longer what I do in production.*

I prototyped Furfle Maps using GeoDesk's awesome GOB format. A planet GOB file is basically full-fidelity OSM-in-a-box, queryable by spatial bbox. Slap an [OpenFreeMap](https://openfreemap.org/) basemap underneath it, and you've got a flexible mapping app.

It worked, which is super cool.

And yet, to be human is to be unhappy with your lot in life.

Specifically:

- UI slowness: GOB files are big! The planet is about 72 GB. Even when you fetch only the bits you care about for your region of interest, it's still kinda chonky, and takes time to decode.
- UI freshness: the planet GOB hosted on [OpenPlanetData](https://openplanetdata.com/) is updated nightly, so you don't see your recent changes on OSM "live".

At about the same time, [SomeoneElse in the OSM forum](https://community.openstreetmap.org/t/current-and-future-osm-querying-tools-overpass-and-alternatives-for-public-applications/150989/41) reminded me about the idea of treating vector tiles like a spatial database of dubious quality.

Well.

Exit GOB mode.

Enter Goblin mode.

![Before: a 72 GB planet GOB feeds Furfle Maps; bus routes in Kitchener take 11.2 s and 16.1 MB. After: vector tiles plus 18.6 GB of goblin sidecars, joined by OSM ID or by position; the same query takes 2.8 s and 2.7 MB.](https://files.furfle.com/site/blog/goblin-mode-before-after.73677794c8.webp "none")

## About Goblin mode

A goblin is "a grotesque creature often depicted as a troublemaker". Yeah, sounds about right for what we're going to do.

The basic premise: how can we make the GOB file worse -- but not too much worse! -- so as to make things faster?

To be super explicit: the GOB file is perfect for full-fidelity use cases. We're willing to give up fidelity in exchange for speed so long as:

- we *mostly* don't need to pick ahead of time what objects are indexed
- we can *mostly* still answer geometry questions like "what does X contain?" and "what contains X?"

"mostly" is doing some heavy lifting, but you get the idea.

### Lying about where things are

It's axiomatic in the ops world that [you don't get bonus points from your users for building a 100% reliable service](https://sre.google/sre-book/embracing-risk/#:~:text=Put%20simply%2C%20a%20user%20on%20a%2099%25%20reliable%20smartphone%20cannot%20tell%20the%20difference%20between%2099.99%25%20and%2099.999%25%20service%20reliability!) -- the users' own flaky systems (e.g. spotty cell reception) mean they can't appreciate the extra reliability.

There's a similar interaction between OSM data and the basemap.

The OpenFreeMap basemap goes up to zoom 14, with 4096x4096 tiles. A pixel at z14 covers about 60 cm.

Meanwhile, the GOB has raw OSM data, which stores coordinates in increments of about 1.1 centimetres.

That precision comes at a storage, transfer and decoding cost, but is pointless for us, since the map itself can't differentiate the two. (And let's just set aside the fact that my Pixel 6a *definitely* isn't recording GPS traces at this level of resolution to begin with!)

Let's make it coarser. Perhaps, say, in steps of about 1.1 to 2.2 metres, whichever doesn't throw out *too* much resolution or cause things to merge that ought not merge.

### Client-side routing

The GOB file is a great source for doing client-side routing: roads exist, intersections intersect. These are very convenient properties on which to build a routing algorithm.

Still, there is a cost to storing all that information, even if we're now storing it only coarsely.

A person might be tempted to look longingly at the basemap tiles, which seem to duplicate that very same information.

Perhaps we could drive client-side routing from them.

Turns out, we can. There are some wrinkles due to simplification of the geometry and tile clipping. Sometimes we have to make an informed guess as to whether two roads that don't appear to intersect actually do intersect:

![Walking directions routed over the basemap's tiles across a tile edge in Uptown Waterloo. Inset 1: one OSM road cut at the tile edge, its two ends 18 cm apart. Inset 2: two paths joined in OSM, but simplification moved the other path 65 cm away, so the router must guess the join.](https://files.furfle.com/site/blog/goblin-routing-across-tiles.14407acdcc.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

Is this safe to do? Eh... it's fine. Let's not worry about it.

It works well for roads. Sometimes, it's impossible, though: the basemap may lack certain data altogether (like hiking trails), so those unfortunately aren't safe to drop from our sidecar.

### Wait a second...

If, where we're going, we don't need accurate geometry and we don't need roads, what *else* does the GOB have that we don't need?

A lot!

Many shapes exist in the basemap tiles. If we're willing to accept that they're coarser (we are!), we can just use the tiles as the source of truth.

So long as the coarse basemap shape still lets us answer certain questions -- for example, does park X contain playground Y -- then for our purposes, it's good enough.

Our goblin sidecar -- this is a real term of art in the industry, no snickering, please -- only needs to store tag data and geometry for things that the vector tiles omit or mangle.

### Buildings

For example, it's pretty common for building outlines in basemaps to be merged into a single MultiPolygon feature, with no OSM ID to join against.

You'd think this would mean we can't rely on the basemap.

Ah, but you'd be wrong. Who says a join key has to be an OSM ID?

Why can't it be, say, the centre of the building, stored as a lat/lng?

Or, in fact, *any point* that falls inside the building, allowing us to store the join key with much lower precision.

![Top: about 700 m of Waterloo where hundreds of houses are one basemap feature (2,415 outlines, one ID). Bottom: a close-up of a few of those houses on a grid of points about 1.6 × 2.2 m apart, with each house's OSM outline, the grid points at least 0.75 m inside its walls, and the one point stored; that point lands in exactly one house of the merged feature.](https://files.furfle.com/site/blog/goblin-join-by-point.fbaf415143.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

[Buildings offer all sorts of opportunities for efficient storage](https://www.furfle.com/blog/encoding-buildings-efficiently) if we're willing to give up some accuracy. Reading outlines from the basemap is a little inefficient, though: in the worst case, it can mean downloading and decoding many z14 tiles. To mitigate this, if we know an outline is likely to be needed (for example, it's a commonly queried place like a shop, hospital, etc), we instead store its coarse geometry.

In Goblin mode, it ends up looking like this:

![Uptown Waterloo with each building coloured by how the goblin sidecar stores it. Blue buildings are stored as a point inside them and drawn from the basemap's outline. Orange ones, labelled with their names (CIBC, BMO, The Waterloo Hotel, Empress of India and others), are buildings that are also places, and ship their own shape. Charts: 94.7% of buildings are points at 3.8 bytes each; 5.3% keep their own shape at 29.3 bytes each.](https://files.furfle.com/site/blog/goblin-buildings-stored.84a62e3e45.webp "Data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors")

### Thematic layers

Furfle Maps is about building thematic maps. Unsurprisingly, its use of OSM data lends itself well to slicing up the OSM data by theme. If you're mapping parks, for example, you shouldn't have to pay to download house outlines.

The goblin sidecar is actually a small convoy of sidecars:

![The planet: the goblin sidecars are 18.6 GB, 25.5% of the 72.8 GB GOB, drawn on the same scale. Zoomed in, by sidecar: roads (roads and rails) 4.34 GB, 23%; land (land and water) 4.27 GB, 23%; buildings (other buildings) 2.80 GB, 15%; poi (places, and buildings that are places) 2.76 GB, 15%; routes (route relations and boundaries) 2.46 GB, 13%; addresses (only address tags) 0.52 GB, 3%; points (unnamed nodes) 0.46 GB, 2%; shared tile indexes and way names 0.95 GB, 5%.](https://files.furfle.com/site/blog/goblin-sidecars-planet.ead3cacc5f.webp "none")

Compared to the GOB we started with, the sidecars are much smaller. For queries that can be satisfied with only a single sidecar, the working set is even smaller.

A small confession: the land and water sidecar is cheating. I made the executive decision to drop geometry for woods, wetlands and streams in many cases. These exist mostly as dots until you zoom in to z14. They can be found by tag queries and we've precomputed rough areas and lengths, but complex geometric operations at runtime on them aren't available.

## Challenges

### What's in the basemap

Since Furfle Maps now relies on the basemap not only as background imagery but also for correctness, we need to understand its contents more deeply.

For example, we need to know what OSM IDs it contains, because not every OSM object makes it into a given tileset's schema.

Both OpenFreeMap and Protomaps encode OSM IDs in their corresponding features:

| OSM type | OpenFreeMap | Protomaps |
| --- | --- | --- |
| node | id × 10 + 1 | 2^44 + id |
| way | id × 10 + 2 | 2 × 2^44 + id |
| relation | id × 10 + 3 | 3 × 2^44 + id |
| merged | one member way's id × 10 + 0 | below 2^44 |

For a small extract, it's reasonable to just fetch the tiles from the hosted tileset and interrogate their IDs. For a larger extract, it's reasonable to rebuild the tileset locally to do so.

For the planet, though, you face a difficult choice:

- fetching from a hosted tileset means 256M tiles (for OpenFreeMap's z14 layer) or 1B tiles (for Protomaps' z15 layer) -- not really polite nor feasible
- generating your own tileset means significant storage and compute costs

There are some alternatives, both with drawbacks:

- mirror a pre-existing tileset -- e.g., Protomaps builds nightly tilesets that you are permitted to mirror
  - Pro: 100% accurate
  - Con: costs 130 GB of bandwidth and storage to fetch tiles
- derive a function that uses the Planetiler/tilemaker configuration to predict whether a given ID will be in the tile set, and compute it using some cheaper dataset, like the planet PBF or GOB file
  - Pro: can re-use the PBF/GOB we already have
  - Con: impossible to be 100% accurate due to needing to model impact of simplification rules

If we squint, this looks like the GOB vs Goblin pattern again! We can get full-fidelity precise answers for a cost; or we can YOLO an approximation for almost free.

Well, you know which one we picked, right?

### How fresh is the basemap

Furfle Maps is a hobby project. As a result, I'm limited on how much $ I want to spend on it. Free would be great. A few bucks a month is ok. $20/month is an extravagance that starts to cut into the avocado toast budget.

Once the basemap forms a core part of the service, then we start to worry about how fresh it is. (Of course, if we were _particularly_ clever, we could note how stale it was, and ship a sidecar capable of patching the basemap itself to bring it up to date. For now, that's not on the table.)

At a high level, we have two options: use a version hosted by someone else or host our own.

#### Hosted by someone else

The usual suspects:

- use OpenFreeMap, a free, unlimited hosted OpenMapTiles schema implementation
- use Protomaps, a free hosted Protomaps schema implementation, limited to 1,000,000 tile views/month

But how fresh are they?

Protomaps [notes](https://protomaps.com/api#:~:text=The%20hosted%20basemap%20is%20updated%20at%20an%20irregular%2C%20less%2Dthan%2Dweekly%20frequency%20to%20improve%20the%20cache%20hit%20rate.):

> The hosted basemap is updated at an irregular, less-than-weekly frequency to improve the cache hit rate.

This is true: the current hosted version is 4 months stale.

OpenFreeMap [notes](https://github.com/hyperknot/openfreemap#:~:text=We%20also%20provide%20weekly%20full%20planet%20downloads%20both%20in%20Btrfs%20and%20MBTiles%20formats.):

> We also provide **weekly** full planet downloads both in Btrfs and MBTiles formats.

This is not quite true: if you look at their [index of files](https://btrfs.openfreemap.com/files.txt), the most recent version is about 3 weeks stale as of December 13.

Still, we are what are known as "beggars". We don't get to complain about other people's generosity.

#### Hosted by us

We could build our own map. Or, even better, we could mirror [Protomaps' daily builds](https://maps.protomaps.com/builds/).

That would let us discard the ID predictor hack, too.

...but it means we now have to shuffle hundreds of gigs of data on a regular basis, and pay for storage.

#### Conclusion

Y'know what, a 3 week stale hosted basemap for free is pretty darned awesome. Let's do that.

It introduces a bit of extra wrangling -- if we construct our goblin sidecar from a newer planet, we'll draw some incorrect conclusions about what's already in the basemap. Eh... it's fine. Let's not worry about it.

## The result

All of these changes result in a new goblin sidecar that is about 25% the size of a planet GOB file. It makes a lot of tradeoffs, but fits our needs.

On a concrete use case of `bus routes in kitchener`, measuring time from hitting enter to being done:

- GOB: 11.2s, 16.1MB in 14 reqs
- Goblin: 2.8s, 2.7MB in 31 reqs

-75% wall clock time and -83% bytes! Not bad.

So far, these changes are all about addressing the size/speed of the GOB file.

We still have the problem that the GOB file is only updated daily. In fact, we have a new problem, too: now we also have to generate the goblin sidecar. Let's assume we generate it from the GOB file, so it's still refreshed daily.

A person might be tempted to look longingly at the OSM [changeset replication feed](https://planet.openstreetmap.org/replication/), which seems to offer the hope of much faster updates.

But that's a post for another time.
